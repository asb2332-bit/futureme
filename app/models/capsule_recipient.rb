class CapsuleRecipient < ApplicationRecord
  belongs_to :capsule
  normalizes :email, with: ->(email) { email.strip.downcase }
  validates :email, presence: true, format: { with: URI::MailTo::EMAIL_REGEXP }, length: { maximum: 254 }
  validates :email, uniqueness: { scope: :capsule_id }

  scope :with_pending_notifications, ->(now = Time.current) {
    joins(:capsule).where(capsules: { draft: false }).where(<<~SQL.squish, now: now)
      capsule_recipients.sealed_sent_at IS NULL
      OR (capsules.unlock_at <= :now AND capsule_recipients.unlocked_sent_at IS NULL)
      OR (capsules.unlock_at > :now AND capsule_recipients.reminder_due_at <= :now AND capsule_recipients.reminder_sent_at IS NULL)
    SQL
  }

  def owner?
    email == capsule.user&.email_address
  end

  def deliver_pending!
    with_lock do
      capsule.reload
      return if capsule.draft?

      if !sealed_sent_at
        mail = owner? ? CapsuleMailer.sealed(capsule) : CapsuleMailer.recipient_sealed(self)
        mail.deliver_now!
        sent_at = Time.current
        update!(sealed_sent_at: sent_at, reminder_due_at: reminder_time(sent_at))
      elsif capsule.unlocked? && !unlocked_sent_at
        CapsuleMailer.recipient_unlocked(self).deliver_now!
        update!(unlocked_sent_at: Time.current)
      elsif !capsule.unlocked? && !reminder_sent_at && reminder_due_at && reminder_due_at <= Time.current
        CapsuleMailer.recipient_reminder(self).deliver_now!
        update!(reminder_sent_at: Time.current)
      end
    end
  end

  private

  def reminder_time(sent_at)
    return unless capsule.unlock_at
    [24.hours, 1.hour].map { |lead_time| capsule.unlock_at - lead_time }.find { |time| time > sent_at }
  end
end
