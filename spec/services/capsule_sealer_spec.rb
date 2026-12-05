require "rails_helper"

RSpec.describe CapsuleSealer do
  let(:owner) { User.create!(email_address: "sealer@example.com", password: "a-secure-password") }
  let(:capsule) { owner.capsules.create!(title: "Ready", message: "Saved", draft: true, unlock_at: 1.day.from_now, seal_at: 1.minute.ago) }

  it "seals a due capsule once" do
    expect(described_class.call(capsule, due: true)).to be(true)
    expect(capsule.reload).not_to be_draft
    expect(capsule.seal_at).to be_nil
    expect(described_class.call(capsule, due: true)).to be(false)
  end

  it "polls and seals due capsules" do
    expect { DueCapsuleSealer.run_once }.to change { capsule.reload.draft? }.from(true).to(false)
  end

  it "does not seal before its deadline" do
    capsule.update!(seal_at: 1.minute.from_now)
    expect(described_class.call(capsule, due: true)).to be(false)
    expect(capsule.reload).to be_draft
  end

  it "notifies the owner, accepted editors, and recipients once per address" do
    editor = User.create!(email_address: "editor@example.com", password: "a-secure-password")
    recipient = User.create!(email_address: "recipient@example.com", password: "a-secure-password")
    capsule.capsule_editors.create!(user: editor)
    capsule.capsule_editors.create!(user: recipient)
    capsule.capsule_invitations.create!(email: "pending@example.com")
    capsule.recipients.create!(email: recipient.email_address)
    ActionMailer::Base.deliveries.clear

    expect(described_class.call(capsule, due: true)).to be(true)
    CapsuleNotifications.deliver_pending(capsule.notification_recipients)
    expect(ActionMailer::Base.deliveries.flat_map(&:to)).to match_array([owner.email_address, editor.email_address, recipient.email_address])
    expect(capsule.recipients.pluck(:email)).to eq([recipient.email_address])
    expect(capsule.notification_recipients.find_by!(email: editor.email_address)).to be_notification_only
    expect(ActionMailer::Base.deliveries.find { |mail| mail.to == [editor.email_address] }.body.decoded).not_to include("/shared/capsules/")
  end
end
