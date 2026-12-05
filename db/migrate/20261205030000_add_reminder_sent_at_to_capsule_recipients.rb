class AddReminderSentAtToCapsuleRecipients < ActiveRecord::Migration[7.1]
  def change
    add_column :capsule_recipients, :reminder_sent_at, :datetime, if_not_exists: true
  end
end
