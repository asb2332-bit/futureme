class Api::CollaboratorsController < ApplicationController
  before_action :require_login

  def create
    capsule = editable_capsules.find(params[:capsule_id])
    invitation = nil
    capsule.with_lock do
      return render json: { error: "Only drafts can have collaborators added." }, status: :unprocessable_entity unless capsule.draft?
      invitation = capsule.capsule_invitations.new(email: params[:email].to_s)
      if invitation.email == capsule.user.email_address
        return render json: { error: "The owner already has access to this capsule." }, status: :unprocessable_entity
      end
      unless invitation.valid?
        return render json: { error: "Enter a valid email address." }, status: :unprocessable_entity
      end
      if capsule.capsule_invitations.exists?(email: invitation.email)
        return render json: { error: "This person has already been invited." }, status: :unprocessable_entity
      end
      invitation.save!
    end
    begin
      CapsuleMailer.collaborator_invitation(invitation).deliver_now!
    rescue StandardError => error
      invitation.destroy!
      Rails.logger.error("Collaborator invitation failed: #{error.class}")
      return render json: { error: "Could not send the invitation. Please try again." }, status: :service_unavailable
    end
    render json: { id: invitation.id, email: invitation.email, accepted: false }, status: :created
  end

  def destroy
    capsule = current_user.capsules.find(params[:capsule_id])
    capsule.with_lock do
      return render json: { error: "A sealed capsule cannot be edited." }, status: :conflict unless capsule.draft?
      invitation = capsule.capsule_invitations.find(params[:id])
      user = User.find_by(email_address: invitation.email)
      capsule.capsule_editors.where(user: user).destroy_all if user
      invitation.destroy!
    end
    head :no_content
  end

  private

  def editable_capsules
    Capsule.where(user_id: current_user.id).or(Capsule.where(draft: true, id: CapsuleEditor.where(user_id: current_user.id).select(:capsule_id)))
  end
end
