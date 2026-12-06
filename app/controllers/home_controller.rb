class HomeController < ApplicationController
  def show
    return redirect_to signup_path unless current_user

    render layout: false
  end
end
