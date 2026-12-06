require 'rails_helper'
require 'rake'

RSpec.describe CapsuleRecipient do
  include ActiveSupport::Testing::TimeHelpers

  def run_notifications
    Rails.application.load_tasks unless Rake::Task.task_defined?('capsules:notify_recipients')
    Rake::Task['capsules:notify_recipients'].reenable
    Rake::Task['capsules:notify_recipients'].invoke
  end

  it 'retries failed mail and sends an unlock notice only after the unlock time' do
    user = User.create!(email_address: 'owner@example.com', password: 'secure-password-123')
    capsule = user.capsules.create!(title: 'Title', message: 'Private', unlock_at: 1.day.from_now)
    recipient = capsule.recipients.create!(email: 'friend@example.com')
    ActionMailer::Base.deliveries.clear
    allow(CapsuleMailer).to receive(:recipient_sealed).and_raise(IOError)
    expect { recipient.deliver_pending! }.to raise_error(IOError)
    expect(recipient.reload.sealed_sent_at).to be_nil
    allow(CapsuleMailer).to receive(:recipient_sealed).and_call_original

    run_notifications
    expect(ActionMailer::Base.deliveries.size).to eq(1)
    expect(recipient.reload.unlocked_sent_at).to be_nil
    capsule.update!(unlock_at: 1.minute.ago)
    2.times { run_notifications }
    expect(ActionMailer::Base.deliveries.size).to eq(2)
    expect(recipient.reload.unlocked_sent_at).to be_present
  end

  it 'sends exactly one reminder the day before a longer capsule opens' do
    freeze_time do
      user = User.create!(email_address: 'owner@example.com', password: 'secure-password-123')
      opens_at = 3.days.from_now
      capsule = user.capsules.create!(title: 'Title', message: 'Private memory', unlock_at: opens_at)
      recipient = capsule.recipients.create!(email: 'friend@example.com')
      ActionMailer::Base.deliveries.clear

      run_notifications
      expect(recipient.reload.reminder_due_at).to eq(opens_at - 24.hours)
      travel_to(opens_at - 24.hours - 1.second)
      expect { run_notifications }.not_to change(ActionMailer::Base.deliveries, :count)
      travel_to(opens_at - 24.hours)
      expect { 2.times { run_notifications } }.to change(ActionMailer::Base.deliveries, :count).by(1)
      reminder = ActionMailer::Base.deliveries.last
      expect(reminder.subject).to eq('A FutureMe capsule opens soon')
      expect(reminder.text_part.body.decoded).to include(Rails.application.routes.url_helpers.capsule_invitation_link_path(recipient.signed_id(purpose: :capsule_share)))
      expect(reminder.text_part.body.decoded).not_to include('Private memory')
      expect(recipient.reload.reminder_sent_at).to be_present

      travel_to(opens_at)
      expect { 2.times { run_notifications } }.to change(ActionMailer::Base.deliveries, :count).by(1)
      expect(ActionMailer::Base.deliveries.last.subject).to eq('Your FutureMe capsule is ready to open')
    end
  end

  it 'uses an hour for shorter capsules and skips reminders that would be too late' do
    freeze_time do
      user = User.create!(email_address: 'owner@example.com', password: 'secure-password-123')
      opens_at = 3.hours.from_now
      medium = user.capsules.create!(title: 'Later', message: 'Private', unlock_at: opens_at)
      brief = user.capsules.create!(title: 'Soon', message: 'Private', unlock_at: 30.minutes.from_now)
      later_recipient = medium.recipients.create!(email: 'later@example.com')
      soon_recipient = brief.recipients.create!(email: 'soon@example.com')
      ActionMailer::Base.deliveries.clear

      run_notifications
      expect(later_recipient.reload.reminder_due_at).to eq(opens_at - 1.hour)
      expect(soon_recipient.reload.reminder_due_at).to be_nil
      travel_to(opens_at)
      run_notifications
      expect(ActionMailer::Base.deliveries.map(&:subject)).to eq([
        'A FutureMe capsule is waiting for you', 'A FutureMe capsule is waiting for you',
        'Your FutureMe capsule is ready to open', 'Your FutureMe capsule is ready to open'
      ])
    end
  end
end
