require 'rails_helper'

RSpec.describe 'Designing a capsule before signup', type: :request do
  let(:email) { 'designer@example.com' }
  let(:password) { 'a-secure-password' }
  let(:design) { { title: 'Graduation night', theme: 'night', font: 'serif', request_id: SecureRandom.uuid } }

  def submit_design
    post capsule_design_path, params: { capsule_design: design }
  end

  def register(confirmation: password)
    post signup_path, params: { user: { email_address: email, password: password, password_confirmation: confirmation } }
  end

  def log_in
    post login_path, params: { email_address: email, password: password }
  end

  def expect_saved_design
    draft = User.find_by!(email_address: email).capsules.sole
    expect(draft).to have_attributes(title: 'Graduation night', draft: true)
    expect(draft.design.fetch('theme')).to include('background_color' => '#202923', 'accent_color' => '#F5E8C8', 'font' => 'serif')
    expect(response).to redirect_to(home_path)
  end

  it 'opens design first and asks guests to sign up before showing their library' do
    [root_path, '/index.html'].each do |path|
      get path
      expect(response).to have_http_status(:ok)
      assert_select 'h1', text: 'Design your capsule.'
    end
    get home_path
    expect(response).to redirect_to(signup_path)
  end

  it 'keeps the design through a signup error and saves it once on success' do
    expect { submit_design }.not_to change(Capsule, :count)
    expect(response).to redirect_to(signup_path)
    follow_redirect!
    assert_select '.handoff-receipt h2[data-font="serif"]', text: 'Graduation night'
    assert_select '.handoff-receipt a[href=?]', root_path, text: 'Edit design'
    expect { register(confirmation: 'different-password') }.not_to change(Capsule, :count)
    expect(response).to have_http_status(:unprocessable_entity)
    assert_select '.handoff-stock', text: 'Night · Serif'
    expect { register }.to change(Capsule, :count).by(1)
    expect_saved_design

    post logout_path
    expect { log_in }.not_to change(Capsule, :count)
  end

  it 'keeps the guest design when an existing member logs in' do
    account = User.create!(email_address: email, password: password)
    submit_design
    expect(response).to redirect_to(signup_path)
    expect { log_in }.to change { account.capsules.count }.by(1)
    expect_saved_design
  end

  it 'lets a returning member log in from the designer without creating an untouched draft' do
    User.create!(email_address: email, password: password)
    post capsule_design_path, params: { account_action: 'login', capsule_design: { theme: 'sage', font: 'sans' } }
    expect(response).to redirect_to(login_path)
    expect { log_in }.not_to change(Capsule, :count)
    expect(response).to redirect_to(home_path)
  end

  it 'keeps customized stationery when login is chosen directly from the designer' do
    User.create!(email_address: email, password: password)
    post capsule_design_path, params: { account_action: 'login', capsule_design: design }
    expect(response).to redirect_to(login_path)
    expect { log_in }.to change(Capsule, :count).by(1)
    expect_saved_design
  end

  it 'saves a signed-in design without duplicating it if the form is submitted again' do
    User.create!(email_address: email, password: password)
    log_in
    expect { submit_design }.to change(Capsule, :count).by(1)
    expect_saved_design
    expect { submit_design }.not_to change(Capsule, :count)
    expect(response).to redirect_to(home_path)

    design[:title] = 'A second letter'
    expect { submit_design }.to change(Capsule, :count).by(1)
    expect(User.find_by!(email_address: email).capsules.pluck(:title)).to contain_exactly('Graduation night', 'A second letter')
  end

  it 'lets a member at the limit return to the design they could not save' do
    account = User.create!(email_address: email, password: password)
    Capsule::MAX_PER_USER.times { |n| account.capsules.create!(title: "Draft #{n}", message: '', draft: true) }
    log_in
    expect { submit_design }.not_to change(Capsule, :count)
    expect(response).to redirect_to(root_path)
    follow_redirect!
    expect(response.body).to include('Your library is full.', 'Graduation night')
  end
end
