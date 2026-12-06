class ApplicationController < ActionController::Base
  helper_method :current_user, :google_login_enabled?

  private

  def current_user
    @current_user ||= User.find_by(id: session[:user_id])
  end

  def google_login_enabled?
    ENV["GOOGLE_CLIENT_ID"].present? && ENV["GOOGLE_CLIENT_SECRET"].present?
  end

  def require_login
    return if current_user
    if request.path.start_with?("/api/")
      render json: { error: "Please log in." }, status: :unauthorized
    else
      redirect_to login_path, alert: "Please log in."
    end
  end

  def sign_in(user, return_to = nil)
    return_to ||= session[:return_to]
    shared_token = session[:shared_capsule_token]
    collaborator_token = session[:collaborator_invitation_token]
    reset_session
    session[:user_id] = user.id
    if collaborator_token.present? && CapsuleInvitation.find_signed(collaborator_token, purpose: :collaborator_invitation)
      collaborator_invitation_path(collaborator_token)
    elsif shared_token.present? && CapsuleRecipient.find_signed(shared_token, purpose: :capsule_share)
      capsule_invitation_link_path(shared_token)
    elsif return_to == "/create.html"
      return_to
    else
      root_path
    end
  end
end
