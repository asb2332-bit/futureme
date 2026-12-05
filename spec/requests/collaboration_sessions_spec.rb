require "rails_helper"

RSpec.describe "Collaboration sessions", type: :request do
  include ActiveSupport::Testing::TimeHelpers

  let!(:owner) { User.create!(email_address: "owner@example.com", password: "secure-password-123") }
  let!(:editor) { User.create!(email_address: "editor@example.com", password: "secure-password-123") }
  let!(:stranger) { User.create!(email_address: "stranger@example.com", password: "secure-password-123") }
  let!(:recipient) { User.create!(email_address: "recipient@example.com", password: "secure-password-123") }
  let!(:capsule) { owner.capsules.create!(title: "Draft", message: "", draft: true) }

  def login(user)
    post login_path, params: { email_address: user.email_address, password: "secure-password-123" }
  end

  def csrf_headers
    get api_session_path
    { "X-CSRF-Token" => response.parsed_body.fetch("csrf_token") }
  end

  def request_collaboration_session(headers: {})
    post api_capsule_collaboration_session_path(capsule), headers: headers
  end

  def decoded_token
    Rails.application.message_verifier(:collaboration).verified(response.parsed_body.fetch("token"), purpose: :collaboration)
  end

  it "requires login and CSRF protection" do
    request_collaboration_session(headers: csrf_headers)
    expect(response).to have_http_status(:unauthorized)

    login(owner)
    old = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true

    request_collaboration_session
    expect(response).to have_http_status(:unprocessable_entity)

    request_collaboration_session(headers: csrf_headers)
    expect(response).to have_http_status(:created)
  ensure
    ActionController::Base.allow_forgery_protection = old
  end

  it "issues a short-lived no-store collaboration token to the owner" do
    login(owner)

    request_collaboration_session

    expect(response).to have_http_status(:created)
    expect(response.headers["Cache-Control"]).to eq("no-store")
    expect(response.parsed_body).to have_key("token")
    expect(decoded_token).to eq("capsule_id" => capsule.id, "user_id" => owner.id)
  end

  it "issues a token to an accepted editor" do
    capsule.capsule_editors.create!(user: editor)
    login(editor)

    request_collaboration_session

    expect(response).to have_http_status(:created)
    expect(decoded_token).to eq("capsule_id" => capsule.id, "user_id" => editor.id)
  end

  it "denies strangers and delivery recipients" do
    login(stranger)
    request_collaboration_session
    expect(response).to have_http_status(:not_found)

    post logout_path
    capsule.recipients.create!(email: recipient.email_address)
    login(recipient)

    request_collaboration_session
    expect(response).to have_http_status(:not_found)
  end

  it "denies sessions for sealed capsules" do
    capsule.update!(draft: false, message: "Sealed", unlock_at: 1.day.from_now)
    login(owner)

    request_collaboration_session

    expect(response).to have_http_status(:not_found)
  end

  it "makes tokens tamper-proof and short-lived" do
    login(owner)
    request_collaboration_session
    token = response.parsed_body.fetch("token")
    verifier = Rails.application.message_verifier(:collaboration)

    expect(verifier.verified("#{token}tampered", purpose: :collaboration)).to be_nil
    expect(verifier.verified(token, purpose: :other)).to be_nil
    travel 3.minutes do
      expect(verifier.verified(token, purpose: :collaboration)).to be_nil
    end
  end
end
