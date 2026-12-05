class CapsuleSealer
  def self.schedulable?(capsule, at: Time.current)
    return false unless capsule.draft? && capsule.title.to_s.strip.present? && capsule.unlock_at && capsule.unlock_at > at
    capsule.message.to_s.strip.present? || Array(capsule.design["sealed_blocks"]).any? { |block| block.is_a?(Hash) && block["text"].to_s.strip.present? }
  end

  def self.call(capsule, due: false)
    sealed = false
    capsule.with_lock do
      return false unless capsule.draft?
      return false if due && (!capsule.seal_at || capsule.seal_at > Time.current)
      return false unless schedulable?(capsule, at: Time.current)

      capsule.draft = false
      capsule.seal_at = nil
      capsule.save!
      sealed = true
    end
    deliver_notifications(capsule) if sealed
    sealed
  end

  def self.deliver_notifications(capsule)
    capsule.recipients.find_each do |recipient|
      recipient.deliver_pending!
    rescue StandardError => error
      Rails.logger.error("Recipient notification failed for recipient #{recipient.id}: #{error.class}")
    end
    CapsuleMailer.sealed(capsule).deliver_now!
  rescue StandardError => error
    Rails.logger.error("Capsule confirmation email failed for capsule #{capsule.id}: #{error.class}")
  end
  private_class_method :deliver_notifications
end
