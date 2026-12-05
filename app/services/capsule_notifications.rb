class CapsuleNotifications
  def self.add_participants(capsule)
    emails = capsule.capsule_editors.joins(:user).pluck("users.email_address")
    emails << capsule.user&.email_address
    emails.compact.uniq.each do |email|
      capsule.notification_recipients.find_or_create_by!(email: email) { |recipient| recipient.notification_only = true }
    end
  end

  def self.deliver_pending(recipients)
    recipients.find_each do |recipient|
      recipient.deliver_pending!
    rescue StandardError => error
      Rails.logger.error("Capsule notification failed for recipient #{recipient.id}: #{error.class}")
    end
  end
end
