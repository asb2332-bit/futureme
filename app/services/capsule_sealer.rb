class CapsuleSealer
  def self.schedulable?(capsule, at: Time.current)
    return false unless capsule.draft? && capsule.title.to_s.strip.present? && capsule.unlock_at && capsule.unlock_at > at
    capsule.message_content?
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
      CapsuleNotifications.add_participants(capsule)
      sealed = true
    end
    CapsuleNotifications.deliver_pending(capsule.notification_recipients) if sealed
    sealed
  end
end
