Before("@personal_messages") do
  @previous_browser_settings = [Capybara.app_host, Capybara.server_host, Capybara.server_port]
  Capybara.server_host = "127.0.0.1"
  Capybara.server_port = CollaborationBrowserTest.server_port
  # The isolated browser should never connect to the user's development gateway on port 3001.
  Capybara.app_host = "http://futureme-test.localhost:#{Capybara.server_port}"
end

After("@personal_messages") do
  Capybara.app_host, Capybara.server_host, Capybara.server_port = @previous_browser_settings
end

Given("two collaborators open the same draft in separate test sessions") do
  owner = User.create!(email_address: "private-owner@example.test", password: "a-secure-password")
  editor = User.create!(email_address: "private-editor@example.test", password: "a-secure-password")
  @personal_draft = owner.capsules.create!(title: "Personal sections", message: "Shared poster words", draft: true)
  @personal_draft.capsule_editors.create!(user: editor)
  { personal_owner: owner, personal_editor: editor }.each do |session, user|
    using_session(session) do
      collaboration_login(user.email_address)
      visit "/create.html?id=#{@personal_draft.id}"
      expect(page).to have_button("Show to collaborators", disabled: false)
      expect(all("#step-write input, #step-write textarea").map { |field| field[:id] }).to eq(%w[title-input message-input personal-message])
    end
  end
end

When("the owner writes a personal message and the collaborator writes another") do
  using_session(:personal_owner) { fill_in "personal-message", with: "The owner's private section" }
  using_session(:personal_editor) { fill_in "personal-message", with: "The editor's own section" }
end

Then("each collaborator can see only their own personal message") do
  using_session(:personal_owner) do
    expect(page).to have_field("personal-message", with: "The owner's private section")
    expect(page).not_to have_content("The editor's own section")
  end
  using_session(:personal_editor) do
    expect(page).to have_field("personal-message", with: "The editor's own section")
    expect(page).not_to have_content("The owner's private section")
  end
end

When("the owner shows their message to collaborators") do
  using_session(:personal_owner) { click_button "Show to collaborators" }
end

Then("the collaborator can read the owner's message in its own section") do
  using_session(:personal_editor) do
    expect(page).to have_css("aside #shared-message-list article", text: "The owner's private section")
    expect(page).to have_field("personal-message", with: "The editor's own section")
  end
end

Then("the collaborator's personal preview shows only their own message") do
  using_session(:personal_editor) do
    click_button "My message"
    within("#personal-message-preview") do
      expect(page).to have_content("The editor's own section")
      expect(page).not_to have_content("The owner's private section")
      expect(page).not_to have_content("Shared poster words")
    end
    expect(page).not_to have_css("#stage", visible: true)
    click_button "Shared poster"
    expect(page).to have_css("#poster-preview", text: "Shared poster words")
  end
end

When("the owner hides their message from collaborators") do
  using_session(:personal_owner) { click_button "Hide from collaborators" }
end

Then("the collaborator can see only their own message again") do
  using_session(:personal_editor) do
    expect(page).not_to have_css("#shared-message-list article", text: "The owner's private section")
    expect(page).to have_field("personal-message", with: "The editor's own section")
  end
end
