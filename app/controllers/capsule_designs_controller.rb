class CapsuleDesignsController < ApplicationController
  layout false

  def new
    @design = session[:capsule_design] || {}
  end

  def create
    fields = params.require(:capsule_design).permit(:title, :theme, :font, :request_id)
    @design = {
      "title" => fields[:title].to_s.strip,
      "theme" => fields[:theme].presence || "sage",
      "font" => fields[:font].presence || "sans",
      "request_id" => fields[:request_id].to_s
    }

    @design["request_id"] = SecureRandom.uuid unless UUID.match?(@design["request_id"])

    unless @design["title"].size <= 120 && THEMES.key?(@design["theme"]) &&
           FONTS.include?(@design["font"])
      flash.now[:alert] = "Check the title and stationery choices and try again."
      return render :new, status: :unprocessable_entity
    end

    login_requested = !current_user && params[:account_action] == "login"
    if login_requested && @design["title"].blank? && @design["theme"] == "sage" && @design["font"] == "sans"
      session.delete(:capsule_design)
      return redirect_to login_path, status: :see_other
    end

    session[:capsule_design] = @design
    if current_user
      redirect_to save_capsule_design(current_user), status: :see_other
    else
      redirect_to login_requested ? login_path : signup_path, status: :see_other
    end
  end
end
