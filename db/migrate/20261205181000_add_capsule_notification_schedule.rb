class AddCapsuleNotificationSchedule < ActiveRecord::Migration[7.1]
  def up
    add_column :capsule_recipients, :notification_only, :boolean, null: false, default: false
    add_column :capsule_recipients, :reminder_due_at, :datetime

    execute <<~SQL
      UPDATE capsule_recipients AS recipient
      SET reminder_due_at = CASE
        WHEN recipient.sealed_sent_at < capsule.unlock_at - INTERVAL '24 hours'
          THEN capsule.unlock_at - INTERVAL '24 hours'
        WHEN recipient.sealed_sent_at < capsule.unlock_at - INTERVAL '1 hour'
          THEN capsule.unlock_at - INTERVAL '1 hour'
      END
      FROM capsules AS capsule
      WHERE recipient.capsule_id = capsule.id AND NOT capsule.draft
        AND recipient.sealed_sent_at IS NOT NULL AND capsule.unlock_at > CURRENT_TIMESTAMP
    SQL
  end

  def down
    remove_column :capsule_recipients, :notification_only
    remove_column :capsule_recipients, :reminder_due_at
  end
end
