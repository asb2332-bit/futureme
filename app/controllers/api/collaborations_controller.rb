class Api::CollaborationsController < ApplicationController
  skip_before_action :verify_authenticity_token, only: :verify

  def verify
    response.headers["Cache-Control"] = "no-store"
    payload = Rails.application.message_verifier(:collaboration).verified(params[:token], purpose: :collaboration)
    return head :not_found unless payload.is_a?(Hash)

    capsule_id = Integer(payload["capsule_id"], exception: false)
    user_id = Integer(payload["user_id"], exception: false)
    return head :not_found unless capsule_id && user_id

    editor = Capsule.transaction do
      capsule = Capsule.lock.find_by(id: capsule_id)
      user = User.find_by(id: user_id)
      user if capsule&.draft? && user && (capsule.user_id == user.id || capsule.capsule_editors.exists?(user_id: user.id))
    end
    return head :not_found unless editor

    render json: { user_id: user_id, capsule_id: capsule_id, email_address: editor.email_address }
  rescue ActiveSupport::MessageVerifier::InvalidSignature
    head :not_found
  end
end
