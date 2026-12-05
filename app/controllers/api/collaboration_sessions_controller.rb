class Api::CollaborationSessionsController < ApplicationController
  before_action :require_login

  def create
    capsule = Capsule.find(params[:capsule_id])
    token = nil

    capsule.with_lock do
      authorized = capsule.user_id == current_user.id || capsule.capsule_editors.exists?(user_id: current_user.id)
      raise ActiveRecord::RecordNotFound unless capsule.draft? && authorized

      token = Rails.application.message_verifier(:collaboration).generate(
        { "capsule_id" => capsule.id, "user_id" => current_user.id },
        purpose: :collaboration,
        expires_in: 2.minutes
      )
    end

    response.headers["Cache-Control"] = "no-store"
    render json: { token: token }, status: :created
  end
end
