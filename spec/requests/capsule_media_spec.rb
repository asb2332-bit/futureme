require "rails_helper"

RSpec.describe "Capsule media", type: :request do
  let!(:owner) { User.create!(email_address: "owner@example.com", password: "secure-password-123") }
  let!(:editor) { User.create!(email_address: "editor@example.com", password: "secure-password-123") }
  let!(:capsule) { owner.capsules.create!(title: "Draft", message: "", draft: true) }

  def login(user)
    post login_path, params: { email_address: user.email_address, password: "secure-password-123" }
  end

  def image
    Rack::Test::UploadedFile.new(Rails.root.join("spec/fixtures/files/capsule.png"), "image/png")
  end

  def grant_lease(user = owner)
    capsule.capsule_editor_leases.create!(user: user, connection_id: SecureRandom.uuid, expires_at: 1.minute.from_now)
  end

  it "requires an active lease to add media, then returns the shared manifest" do
    login(owner)
    capsule.capsule_editor_leases.create!(user: owner, connection_id: SecureRandom.uuid, expires_at: 1.minute.ago)

    expect {
      post api_capsule_media_path(capsule), params: { kind: "image", file: image }
    }.not_to change(ActiveStorage::Attachment, :count)
    expect(response).to have_http_status(:forbidden)

    grant_lease
    post api_capsule_media_path(capsule), params: { kind: "image", file: image }

    expect(response).to have_http_status(:created)
    descriptor = response.parsed_body
    expect(descriptor).to include("kind" => "image", "size" => image.size)
    expect(capsule.reload.images.blobs.sole).to be_analyzed

    get api_capsule_media_path(capsule)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to contain_exactly(descriptor)
  end

  it "rejects a declared MIME type that disagrees with Marcel" do
    login(owner)
    grant_lease
    spoofed_image = Rack::Test::UploadedFile.new(Rails.root.join("spec/fixtures/files/capsule.png"), "audio/mpeg")

    expect {
      post api_capsule_media_path(capsule), params: { kind: "image", file: spoofed_image }
    }.not_to change(ActiveStorage::Attachment, :count)
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it "removes a rolled-back upload from storage" do
    login(owner)
    grant_lease
    upload_key = nil
    allow(ActiveStorage::Attachment).to receive(:create!).and_wrap_original do |_original, *arguments, **keywords|
      attributes = keywords.presence || arguments.last
      upload_key = attributes.fetch(:blob).key
      raise ActiveRecord::RecordInvalid.new(ActiveStorage::Attachment.new)
    end

    post api_capsule_media_path(capsule), params: { kind: "image", file: image }

    expect(response).to have_http_status(:unprocessable_entity)
    expect(upload_key).to be_present
    expect(ActiveStorage::Blob.find_by(key: upload_key)).to be_nil
    expect(ActiveStorage::Blob.service.exist?(upload_key)).to be(false)
  end

  it "does not create a partial attachment when documents already use the aggregate limit" do
    login(owner)
    grant_lease
    remaining = Capsule::MAX_MEDIA_SIZE - image.size + 1
    document = ActiveStorage::Blob.create_and_upload!(io: StringIO.new("x" * remaining), filename: "notes.pdf", content_type: "application/pdf")
    capsule.documents.attach(document)

    expect {
      post api_capsule_media_path(capsule), params: { kind: "image", file: image }
    }.not_to change(ActiveStorage::Attachment, :count)
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it "lets an editor detach media only while its lease is active" do
    capsule.capsule_editors.create!(user: editor)
    capsule.images.attach(io: StringIO.new("image"), filename: "image.png", content_type: "image/png")
    attachment = capsule.images.attachments.first
    blob = attachment.blob
    version = capsule.reload.lock_version
    login(editor)

    delete api_capsule_medium_path(capsule, attachment)
    expect(response).to have_http_status(:forbidden)

    grant_lease(editor)
    delete api_capsule_medium_path(capsule, attachment)
    expect(response).to have_http_status(:no_content)
    expect(ActiveStorage::Attachment.exists?(attachment.id)).to be(false)
    expect(ActiveStorage::Blob.exists?(blob.id)).to be(false)
    expect(capsule.reload.lock_version).to eq(version)
  end

  it "does not purge a blob still attached elsewhere" do
    capsule.images.attach(io: StringIO.new("image"), filename: "image.png", content_type: "image/png")
    attachment = capsule.images.attachments.first
    blob = attachment.blob
    other = owner.capsules.create!(title: "Other", message: "", draft: true)
    other.images.attach(blob)
    login(owner)
    grant_lease

    delete api_capsule_medium_path(capsule, attachment)

    expect(response).to have_http_status(:no_content)
    expect(ActiveStorage::Blob.exists?(blob.id)).to be(true)
    expect(other.reload.images.blobs).to contain_exactly(blob)
  end

  it "does not invalidate an owner's seal version when two editors change media" do
    capsule.update!(message: "Committed")
    capsule.capsule_editors.create!(user: editor)
    CapsuleCollaborationDocument.create!(capsule: capsule, state: "yjs")
    version = capsule.reload.lock_version
    grant_lease(owner)
    grant_lease(editor)

    login(editor)
    post api_capsule_media_path(capsule), params: { kind: "image", file: image }
    expect(response).to have_http_status(:created)
    expect(capsule.reload.lock_version).to eq(version)

    post logout_path
    login(owner)
    post api_capsule_media_path(capsule), params: { kind: "image", file: image }
    expect(response).to have_http_status(:created)
    expect(capsule.reload.lock_version).to eq(version)

    patch api_capsule_path(capsule), params: { capsule: { unlock_at: 1.day.from_now, lock_version: version } }, as: :json
    expect(response).to have_http_status(:ok)

    post "/api/capsules/#{capsule.id}/seal_schedule", as: :json
    expect(response).to have_http_status(:ok)
    capsule.reload.update!(seal_at: 1.second.ago)
    DueCapsuleSealer.run_once
    expect(capsule.reload).not_to be_draft
  end

  it "returns not found for a delayed manifest request after sealing" do
    capsule.update!(draft: false, message: "Sealed", unlock_at: 1.day.from_now)
    login(owner)

    get api_capsule_media_path(capsule)

    expect(response).to have_http_status(:not_found)
  end
end
