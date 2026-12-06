require 'rails_helper'

RSpec.describe 'Capsule collaborators', type: :request do
  let!(:owner) { User.create!(email_address: 'owner@example.com', password: 'secure-password-123') }
  let!(:editor) { User.create!(email_address: 'editor@example.com', password: 'secure-password-123') }
  let!(:stranger) { User.create!(email_address: 'stranger@example.com', password: 'secure-password-123') }
  let!(:capsule) { owner.capsules.create!(title: 'Draft', message: '', draft: true) }

  def login(user)
    post login_path, params: { email_address: user.email_address, password: 'secure-password-123' }
  end

  it 'invites by email, grants draft-only editing on acceptance, and revokes access' do
    login(owner)
    post api_capsule_collaborators_path(capsule), params: { email: 'EDITOR@example.com' }, as: :json
    expect(response).to have_http_status(:created)
    invitation = capsule.capsule_invitations.first
    token = invitation.signed_id(purpose: :collaborator_invitation)
    mail = ActionMailer::Base.deliveries.last
    expect(mail.to).to eq([editor.email_address])
    expect(mail.subject).to include('invited to edit')
    expect(mail.text_part.body.decoded).to include(owner.email_address, collaborator_invitation_path(token))
    expect(capsule.recipients).to be_empty

    post logout_path
    login(stranger)
    get collaborator_invitation_path(token)
    expect(response).to have_http_status(:not_found)
    post collaborator_invitation_path(token)
    expect(response).to have_http_status(:not_found)
    post logout_path
    login(editor)
    get api_capsule_path(capsule), params: { editing: true }
    expect(response).to have_http_status(:not_found)
    post collaborator_invitation_path(token)
    expect(response).to have_http_status(:redirect)
    get api_capsule_path(capsule), params: { editing: true }
    expect(response.parsed_body).to include('message' => '', 'owner' => false)
    expect(response.parsed_body.fetch('collaborators')).to include(include('id' => invitation.id, 'email' => editor.email_address, 'accepted' => true))
    patch api_capsule_path(capsule), params: { capsule: { title: 'Edited', draft: true, lock_version: capsule.reload.lock_version } }, as: :json
    expect(response).to have_http_status(:ok)
    patch api_capsule_path(capsule), params: { capsule: { draft: false, lock_version: capsule.reload.lock_version } }, as: :json
    expect(response).to have_http_status(:forbidden)
    patch api_capsule_path(capsule), params: { capsule: { recipient_emails: ['other@example.com'], lock_version: capsule.reload.lock_version } }, as: :json
    expect(response).to have_http_status(:forbidden)
    patch api_capsule_path(capsule), params: { capsule: { unlock_at: 1.day.from_now, lock_version: capsule.reload.lock_version } }, as: :json
    expect(response).to have_http_status(:forbidden)
    post api_capsule_collaborators_path(capsule), params: { email: stranger.email_address }, as: :json
    expect(response).to have_http_status(:created)
    collaborator_invitation = capsule.capsule_invitations.find_by!(email: stranger.email_address)
    delete api_capsule_collaborator_path(capsule, collaborator_invitation), as: :json
    expect(response).to have_http_status(:not_found)
    post logout_path
    login(owner)
    delete api_capsule_collaborator_path(capsule, invitation), as: :json
    expect(response).to have_http_status(:no_content)
    post logout_path
    login(editor)
    get api_capsule_path(capsule), params: { editing: true }
    expect(response).to have_http_status(:not_found)
    get collaborator_invitation_path(token)
    expect(response).to have_http_status(:gone)
    expect(response.body).to include('This invitation was revoked or expired')
    post collaborator_invitation_path(token)
    expect(response).to have_http_status(:gone)
  end

  it 'preserves an invitation through account signup' do
    invitation = capsule.capsule_invitations.create!(email: 'new@example.com')
    link = collaborator_invitation_path(invitation.signed_id(purpose: :collaborator_invitation))
    get link
    expect(response).to redirect_to(login_path)
    post signup_path, params: { user: { email_address: 'new@example.com', password: 'secure-password-123', password_confirmation: 'secure-password-123' } }
    expect(response).to redirect_to(link)
    get link
    expect(response).to have_http_status(:ok)
    post link
    expect(response).to redirect_to("/create.html?id=#{capsule.id}")
  end

  it 'removes collaborator access after sealing and prevents stale saves' do
    invitation = capsule.capsule_invitations.create!(email: editor.email_address)
    login(editor)
    post collaborator_invitation_path(invitation.signed_id(purpose: :collaborator_invitation))
    version = capsule.lock_version
    capsule.update!(title: 'Owner edit')
    patch api_capsule_path(capsule), params: { capsule: { title: 'Stale', lock_version: version } }, as: :json
    expect(response).to have_http_status(:conflict)
    capsule.update!(draft: false, message: 'Done', unlock_at: 1.day.from_now)
    get api_capsule_path(capsule), params: { editing: true }
    expect(response).to have_http_status(:not_found)
    patch api_capsule_path(capsule), params: { capsule: { title: 'Too late', lock_version: capsule.lock_version } }, as: :json
    expect(response).to have_http_status(:not_found)
  end
end
