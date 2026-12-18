require "securerandom"
require "timeout"

def concurrency_connected?
  page.has_css?("#collaboration-status", text: "Poster collaboration connected.", visible: true, wait: 1)
end

def wait_for_concurrency_connection
  expect(page).to have_current_path(/create\.html/)
  expect(page).to have_css("#collaboration-status", text: "Poster collaboration connected.", visible: true, wait: 10)
  expect(find_field("personal-message")).not_to be_disabled
end

def concurrency_login(user)
  visit "/login"
  fill_in "Email", with: user.email_address
  fill_in "Password", with: "a-secure-password"
  click_button "Log in"
  expect(page).to have_css(".account-name[title='#{user.email_address}']")
end

def concurrency_login_and_open(user, capsule)
  concurrency_login(user)
  visit "/create.html?id=#{capsule.id}"
  wait_for_concurrency_connection
end

Given("a draft owner and four accepted collaborators exist") do
  token = "#{Process.pid}-#{SecureRandom.hex(6)}"
  @concurrency_owner = User.create!(email_address: "concurrency-owner-#{token}@example.com", password: "a-secure-password")
  @concurrency_collaborators = 4.times.map do |index|
    User.create!(email_address: "concurrency-editor-#{index}-#{token}@example.com", password: "a-secure-password")
  end
  @concurrency_capsule = @concurrency_owner.capsules.create!(title: "Concurrent draft #{token}", message: "Initial message", draft: true)
  @concurrency_collaborators.each do |collaborator|
    @concurrency_capsule.capsule_invitations.create!(email: collaborator.email_address, accepted_at: Time.current)
    @concurrency_capsule.capsule_editors.create!(user: collaborator)
  end
  @concurrency_sessions = {
    owner: "concurrency-owner-#{token}",
    first: "concurrency-first-#{token}",
    second: "concurrency-second-#{token}",
    third: "concurrency-third-#{token}",
    fourth: "concurrency-fourth-#{token}"
  }
end

When("the owner, three distinct collaborators, and a duplicate tab for the first collaborator open the draft") do
  using_session(@concurrency_sessions[:owner]) do
    concurrency_login_and_open(@concurrency_owner, @concurrency_capsule)
  end
  using_session(@concurrency_sessions[:first]) do
    concurrency_login_and_open(@concurrency_collaborators[0], @concurrency_capsule)
    @concurrency_duplicate_tab = open_new_window
    within_window(@concurrency_duplicate_tab) do
      visit "/create.html?id=#{@concurrency_capsule.id}"
      wait_for_concurrency_connection
    end
  end
  @concurrency_collaborators[1, 2].each_with_index do |collaborator, index|
    using_session(@concurrency_sessions.fetch([:second, :third][index])) do
      concurrency_login_and_open(collaborator, @concurrency_capsule)
    end
  end
end

Then("the owner and three distinct collaborators are connected to the draft") do
  colors = [:owner, :first, :second, :third].map do |name|
    using_session(@concurrency_sessions.fetch(name)) do
      expect(concurrency_connected?).to be(true)
      page.evaluate_script("document.querySelector('#owner-avatar').style.getPropertyValue('--collaborator-color')")
    end
  end
  expect(colors).to contain_exactly("var(--blue)", "#6f56a5", "#167f78", "#b85c2b")
  using_session(@concurrency_sessions[:first]) do
    within_window(@concurrency_duplicate_tab) do
      expect(concurrency_connected?).to be(true)
      expect(page.evaluate_script("document.querySelector('#owner-avatar').style.getPropertyValue('--collaborator-color')")).to eq(colors[1])
    end
  end
end

Then("the fourth distinct collaborator is rejected from the draft") do
  using_session(@concurrency_sessions[:fourth]) do
    concurrency_login(@concurrency_collaborators[3])
    visit "/create.html?id=#{@concurrency_capsule.id}"
    expect(page).to have_css("#collaboration-status", text: "Poster collaboration stopped: This capsule already has three collaborators.", visible: true, wait: 10)
  end
end

When("the first collaborator closes both of their draft tabs") do
  using_session(@concurrency_sessions[:first]) do
    @concurrency_duplicate_tab.close
    page.reset!
  end
end

Then("the fourth distinct collaborator can connect to the draft") do
  using_session(@concurrency_sessions[:fourth]) do
    Timeout.timeout(10) do
      loop do
        visit "/create.html?id=#{@concurrency_capsule.id}"
        break if concurrency_connected?

        sleep 0.1
      end
    end
    expect(find_field("personal-message")).not_to be_disabled
  end
rescue Timeout::Error
  raise "The fourth collaborator did not connect after the first collaborator left"
end

def append_concurrency_title(edit)
  creation_step("collaborate")
  input = find_field("title-input")
  page.execute_script("arguments[0].value += arguments[1]; arguments[0].dispatchEvent(new Event('input', { bubbles: true }))", input, edit)
end

When("the connected accounts and duplicate tab edit the title at the same time") do
  @concurrency_title_edits = [" owner", " first", " second", " third", " duplicate"]
  [:owner, :first, :second, :third].each_with_index do |name, index|
    using_session(@concurrency_sessions.fetch(name)) { append_concurrency_title(@concurrency_title_edits[index]) }
  end
  using_session(@concurrency_sessions[:first]) do
    within_window(@concurrency_duplicate_tab) { append_concurrency_title(@concurrency_title_edits.last) }
  end
end

Then("every connected account sees all title edits") do
  [:owner, :first, :second, :third].each do |name|
    using_session(@concurrency_sessions.fetch(name)) do
      find(".create-steps [data-show-step='design']").click
      @concurrency_title_edits.each do |edit|
        expect(page).to have_css("#poster-preview [aria-label='Title']", text: edit, wait: 10)
      end
    end
  end
  using_session(@concurrency_sessions[:first]) do
    within_window(@concurrency_duplicate_tab) do
      find(".create-steps [data-show-step='design']").click
      @concurrency_title_edits.each do |edit|
        expect(page).to have_css("#poster-preview [aria-label='Title']", text: edit, wait: 10)
      end
    end
  end
end
