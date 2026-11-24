require "rails_helper"

RSpec.describe "Legal pages", type: :request do
  it "serves the privacy policy and terms" do
    get privacy_path
    expect(response).to have_http_status(:ok)
    expect(response.body).to include("Privacy Policy")

    get terms_path
    expect(response).to have_http_status(:ok)
    expect(response.body).to include("Terms of Service")
  end
end
