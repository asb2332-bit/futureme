require "rails_helper"

RSpec.describe "Collaboration verification", type: :request do
  include ActiveSupport::Testing::TimeHelpers

  let!(:owner) { User.create!(email_address: "owner@example.com", password: "secure-password-123") }
  let!(:editor) { User.create!(email_address: "editor@example.com", password: "secure-password-123") }
  let!(:capsule) { owner.capsules.create!(title: "Draft", message: "", draft: true) }

  def token_for(user, capsule, expires_in: 2.minutes)
    Rails.application.message_verifier(:collaboration).generate(
      { "capsule_id" => capsule.id, "user_id" => user.id },
      purpose: :collaboration,
      expires_in: expires_in
    )
  end

  def verify(token)
    post api_collaboration_verify_path, params: { token: token }, as: :json
  end

  it "verifies a current draft editor without a Rails session" do
    capsule.capsule_editors.create!(user: editor)

    verify(token_for(editor, capsule))

    expect(response).to have_http_status(:ok)
    expect(response.headers["Cache-Control"]).to eq("no-store")
    expect(response.parsed_body).to eq("user_id" => editor.id, "capsule_id" => capsule.id, "email_address" => editor.email_address)
  end

  it "skips CSRF protection only for token verification" do
    old = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true

    verify(token_for(owner, capsule))

    expect(response).to have_http_status(:ok)
  ensure
    ActionController::Base.allow_forgery_protection = old
  end

  it "returns not found for tampered, expired, and wrong-purpose tokens" do
    token = token_for(owner, capsule)

    verify("#{token}tampered")
    expect(response).to have_http_status(:not_found)

    wrong_purpose = Rails.application.message_verifier(:collaboration).generate(
      { "capsule_id" => capsule.id, "user_id" => owner.id }, purpose: :other
    )
    verify(wrong_purpose)
    expect(response).to have_http_status(:not_found)

    travel 3.minutes do
      verify(token)
      expect(response).to have_http_status(:not_found)
    end
  end

  it "rechecks access and draft status after the token was issued" do
    capsule.capsule_editors.create!(user: editor)
    token = token_for(editor, capsule)

    capsule.capsule_editors.destroy_all
    verify(token)
    expect(response).to have_http_status(:not_found)

    capsule.capsule_editors.create!(user: editor)
    capsule.update!(draft: false, message: "Sealed", unlock_at: 1.day.from_now)
    verify(token)
    expect(response).to have_http_status(:not_found)

    capsule.destroy!
    verify(token)
    expect(response).to have_http_status(:not_found)
  end
end
