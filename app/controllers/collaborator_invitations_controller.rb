class CollaboratorInvitationsController < ApplicationController
  before_action :find_invitation

  def show
    unless current_user
      session[:collaborator_invitation_token] = params[:id]
      return redirect_to login_path, notice: "Sign in or create an account to accept the invitation."
    end
    raise ActiveRecord::RecordNotFound unless @invitation.email == current_user.email_address && @invitation.capsule.draft?
  end

  def create
    return redirect_to login_path unless current_user
    capsule = @invitation.capsule
    capsule.with_lock do
      @invitation.reload
      raise ActiveRecord::RecordNotFound unless @invitation.email == current_user.email_address && capsule.draft?
      capsule.capsule_editors.find_or_create_by!(user: current_user)
      @invitation.update!(accepted_at: Time.current) unless @invitation.accepted_at?
    end
    session.delete(:collaborator_invitation_token)
    redirect_to "/create.html?id=#{capsule.id}", notice: "You can now edit this draft."
  end

  private

  def find_invitation
    @invitation = CapsuleInvitation.find_signed(params[:id], purpose: :collaborator_invitation)
    raise ActiveRecord::RecordNotFound unless @invitation
  end
end
