class DueCapsuleSealer
  POLL_INTERVAL = 15.seconds

  def self.run
    loop do
      run_once
      sleep POLL_INTERVAL
    end
  end

  def self.run_once
    Capsule.where(draft: true).where("seal_at <= ?", Time.current).find_each do |capsule|
      CapsuleSealer.call(capsule, due: true)
    rescue StandardError => error
      Rails.logger.error("Automatic capsule sealing failed for #{capsule.id}: #{error.class}")
    end
  end
end
