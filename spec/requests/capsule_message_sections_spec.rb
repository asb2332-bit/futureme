require "rails_helper"

RSpec.describe "Personal capsule messages", type: :request do
  let(:password) { "a-secure-password" }
  let(:owner) { User.create!(email_address: "owner@example.com", password: password) }
  let(:editor) { User.create!(email_address: "editor@example.com", password: password) }
  let(:capsule) { owner.capsules.create!(title: "Our future", message: "", draft: true, unlock_at: 1.day.from_now) }
  let(:path) { "/api/capsules/#{capsule.id}/message_sections" }

  before { capsule.capsule_editors.create!(user: editor) }

  def login_as(account)
    post "/login", params: { email_address: account.email_address, password: password }
  end

  def save_section(body, shared: false, version: nil)
    patch path, params: { message_section: { body: body, shared: shared, lock_version: version } }, as: :json
  end

  it "shares only the author's chosen section and removes it again when hidden" do
    login_as(owner)
    save_section("Owner's first draft")
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.fetch("mine")).to include("body" => "Owner's first draft", "shared" => false)
    version = response.parsed_body.dig("mine", "lock_version")

    login_as(editor)
    get path
    expect(response.parsed_body).to eq("mine" => { "body" => "", "shared" => false, "lock_version" => nil }, "shared" => [])
    expect(response.headers["Cache-Control"]).to eq("no-store")
    save_section("Editor's own words", shared: true)
    expect(response).to have_http_status(:ok)

    login_as(owner)
    save_section("Owner's first draft", shared: true, version: version)
    expect(response.parsed_body.fetch("shared")).to eq([{ "author" => "editor", "body" => "Editor's own words" }])
    version = response.parsed_body.dig("mine", "lock_version")
    login_as(editor)
    get path
    expect(response.parsed_body.fetch("shared")).to eq([{ "author" => "owner", "body" => "Owner's first draft" }])
    expect(response.parsed_body.dig("mine", "body")).to eq("Editor's own words")

    login_as(owner)
    save_section("Owner's private revision", version: version)
    expect(response).to have_http_status(:ok)
    login_as(editor)
    get path
    expect(response.parsed_body.fetch("shared")).to be_empty
    get api_capsule_path(capsule), params: { editing: true }
    expect(response.body).not_to include("Owner's private revision")
    expect(capsule.reload.message).to be_blank
  end

  it "rejects stale writes, including a second tab that loaded before the first save" do
    login_as(owner)
    save_section("Current private text")
    expect(response).to have_http_status(:ok)
    save_section("Stale text", shared: true)
    expect(response).to have_http_status(:conflict)
    expect(capsule.message_sections.sole).to have_attributes(body: "Current private text", shared: false)
  end

  it "hides content from outsiders and stops sharing a removed editor's section" do
    login_as(editor)
    save_section("Removed editor's text", shared: true)
    outsider = User.create!(email_address: "outsider@example.com", password: password)
    login_as(outsider)
    get path
    expect(response).to have_http_status(:not_found)

    capsule.capsule_editors.find_by!(user: editor).destroy!
    login_as(owner)
    get path
    expect(response.parsed_body.fetch("shared")).to be_empty
    login_as(editor)
    save_section("Another edit", version: 0)
    expect(response).to have_http_status(:not_found)
  end

  it "seals personal sections and only returns them after unlock" do
    login_as(owner)
    save_section("Private until unlock")
    post "#{api_capsule_path(capsule)}/seal_schedule", params: { seal_at: 1.hour.from_now.iso8601 }
    expect(response).to have_http_status(:ok)
    expect(CapsuleSealer.call(capsule.reload)).to be(true)

    get api_capsule_path(capsule)
    expect(response.parsed_body).not_to have_key("message_sections")
    get path
    expect(response).to have_http_status(:not_found)

    capsule.update!(unlock_at: 1.minute.ago)
    get api_capsule_path(capsule)
    expect(response.parsed_body.fetch("message_sections")).to eq([{ "author" => "owner", "body" => "Private until unlock" }])
  end
end
