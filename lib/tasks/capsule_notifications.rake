namespace :capsules do
  desc "Send pending capsule notices and reminders"
  task notify_recipients: :environment do
    CapsuleNotifications.deliver_pending(CapsuleRecipient.with_pending_notifications)
  end
end
