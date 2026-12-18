require "socket"
require "timeout"

module CollaborationBrowserTest
  GATEWAY_PORT = 3001

  module_function

  def server_port
    @server_port ||= begin
      server = TCPServer.new("127.0.0.1", 0)
      server.addr[1]
    ensure
      server&.close
    end
  end

  def wait_for_gateway(pid, log_path)
    Timeout.timeout(10) do
      loop do
        exited = Process.waitpid(pid, Process::WNOHANG)
        raise "Collaboration gateway exited:\n#{File.read(log_path)}" if exited

        begin
          TCPSocket.open("127.0.0.1", GATEWAY_PORT).close
          return
        rescue Errno::ECONNREFUSED, SocketError
          sleep 0.1
        end
      end
    end
  rescue Timeout::Error
    raise "Collaboration gateway did not listen on #{GATEWAY_PORT}:\n#{File.read(log_path)}"
  end

  def stop_gateway(pid)
    Process.kill("TERM", pid)
    Timeout.timeout(5) { Process.wait(pid) }
  rescue Errno::ESRCH, Errno::ECHILD
    nil
  rescue Timeout::Error
    Process.kill("KILL", pid)
    Process.wait(pid)
  end
end

Before("@collaboration") do
  raise "Collaboration browser test must use the Rails test environment" unless Rails.env.test?

  Capybara.server_host = "localhost"
  Capybara.server_port = CollaborationBrowserTest.server_port
  Capybara.app_host = "http://localhost:#{Capybara.server_port}"
  log_path = Rails.root.join("tmp", "collaboration-browser-gateway-#{Process.pid}.log")
  environment = {
    "NODE_ENV" => "test",
    "RAILS_ENV" => "test",
    "DATABASE_URL" => nil,
    "POSTGRES_DB" => "futureme_test",
    "COLLABORATION_BIND_HOST" => "127.0.0.1",
    "COLLABORATION_PORT" => CollaborationBrowserTest::GATEWAY_PORT.to_s,
    "COLLABORATION_VERIFY_URL" => "http://localhost:#{Capybara.server_port}/api/collaboration/verify",
    "COLLABORATION_ORIGIN" => nil
  }
  @collaboration_gateway_log = log_path
  @collaboration_gateway_pid = Process.spawn(environment, "node", "collaboration/gateway.mjs", chdir: Rails.root.to_s,
    out: log_path.to_s, err: log_path.to_s)
  CollaborationBrowserTest.wait_for_gateway(@collaboration_gateway_pid, log_path)
end

After("@collaboration") do
  CollaborationBrowserTest.stop_gateway(@collaboration_gateway_pid) if @collaboration_gateway_pid
  # Keep the gateway log when this browser proof fails; it is under tmp/.
  File.delete(@collaboration_gateway_log) if @collaboration_gateway_log && File.exist?(@collaboration_gateway_log) && ENV["KEEP_COLLABORATION_GATEWAY_LOG"] != "1"
  Capybara.app_host = nil
end

def collaboration_login(email)
  visit "/login"
  fill_in "Email", with: email
  fill_in "Password", with: "a-secure-password"
  click_button "Log in"
  expect(page).to have_css(".account-name[title='#{email}']")
end

def wait_for_collaboration
  expect(page).to have_current_path(/create\.html/)
  expect(page).to have_css("#collaboration-status", text: /Poster collaboration (connected|saved)/, visible: true, wait: 10)
  expect(find_field("personal-message")).not_to be_disabled
end

Given("an owner and accepted collaborator are signed in to a shared draft") do
  @collaboration_owner = User.create!(email_address: "collaboration-owner@example.com", password: "a-secure-password")
  @collaboration_editor = User.create!(email_address: "collaboration-editor@example.com", password: "a-secure-password")
  @collaboration_capsule = @collaboration_owner.capsules.create!(title: "Shared draft", message: "Initial message", draft: true)
  invitation = @collaboration_capsule.capsule_invitations.create!(email: @collaboration_editor.email_address)
  invitation_path = collaborator_invitation_path(invitation.signed_id(purpose: :collaborator_invitation))

  using_session(:collaboration_owner) do
    collaboration_login(@collaboration_owner.email_address)
    visit "/create.html?id=#{@collaboration_capsule.id}"
    wait_for_collaboration
  end

  using_session(:collaboration_editor) do
    collaboration_login(@collaboration_editor.email_address)
    visit invitation_path
    click_button "Accept invitation"
    expect(page).to have_current_path("/create.html?id=#{@collaboration_capsule.id}")
    wait_for_collaboration
    expect(page).not_to have_css(".create-steps [data-show-step='deliver']", visible: :visible)
    expect(page).not_to have_button("Schedule sealing", visible: :visible)
  end

  expect(@collaboration_capsule.capsule_editors.where(user: @collaboration_editor)).to exist
  expect(invitation.reload.accepted_at).to be_present
end

When("the owner changes the shared message to {string}") do |message|
  using_session(:collaboration_owner) do
    fill_in "message-input", with: message
    expect(page).to have_css("#collaboration-status", text: "Poster saved.", visible: true, wait: 10)
    page.execute_script("document.activeElement.blur()")
  end
end

When("the collaborator changes the shared message to {string}") do |message|
  using_session(:collaboration_editor) do
    fill_in "message-input", with: message
    expect(page).to have_css("#collaboration-status", text: "Poster saved.", visible: true, wait: 10)
    page.execute_script("document.activeElement.blur()")
  end
end

Then("the collaborator sees {string} in the shared message") do |message|
  using_session(:collaboration_editor) do
    expect(page).to have_field("message-input", with: message, wait: 10)
  end
end

Then("the owner sees {string} in the shared message") do |message|
  using_session(:collaboration_owner) do
    expect(page).to have_field("message-input", with: message, wait: 10)
  end
end

Then("the shared message is persisted as {string}") do |message|
  expect(@collaboration_capsule.reload.message).to eq(message)
  expect(@collaboration_capsule.collaboration_document).to be_present
end

When("the owner seals the shared draft") do
  using_session(:collaboration_owner) do
    find(".create-steps [data-show-step='deliver']").click
    set_unlock_time(1.day.from_now)
    click_button "Schedule sealing"
    expect(page).to have_content("will seal automatically", wait: 10)
  end
  @collaboration_capsule.reload.update!(seal_at: 1.second.ago)
  DueCapsuleSealer.run_once
  expect(@collaboration_capsule.reload).not_to be_draft
end

Then("the collaborator can no longer persist {string}") do |message|
  using_session(:collaboration_editor) do
    fill_in "message-input", with: message
    expect(page).to have_css("#collaboration-status", text: /Poster collaboration (stopped|is disconnected)/, visible: true, wait: 10)
  end
  expect(@collaboration_capsule.reload.message).not_to eq(message)
end

def set_unlock_time(value)
  page.execute_script(<<~JS, value.strftime("%Y-%m-%d"), value.strftime("%H:%M"), 10.minutes.from_now.strftime("%Y-%m-%dT%H:%M"))
    const date = document.querySelector("#unlock-date");
    const time = document.querySelector("#unlock-time");
    date.value = arguments[0];
    date.dispatchEvent(new Event("change", { bubbles: true }));
    time.value = arguments[1];
    time.dispatchEvent(new Event("change", { bubbles: true }));
    const sealDate = document.querySelector("#seal-schedule-date");
    const sealTime = document.querySelector("#seal-schedule-time");
    sealDate.value = arguments[2].slice(0, 10);
    sealDate.dispatchEvent(new Event("change", { bubbles: true }));
    sealTime.value = arguments[2].slice(11, 16);
    sealTime.dispatchEvent(new Event("change", { bubbles: true }));
  JS
end

def collaboration_block_geometry(label)
  block = find("#poster-preview [aria-label='#{label}']")
  page.evaluate_script("[arguments[0].style.left, arguments[0].style.top]", block)
end

def expect_shared_collaboration_poster
  expect(page).to have_field("title-input", with: "Shared poster title", wait: 10)
  expect(page).to have_css("#poster-preview [aria-label='Text block']", text: "Shared extra text", wait: 10)
  canvas = find("#poster-preview .editor-canvas")
  expect(page.evaluate_script("arguments[0].style.backgroundColor", canvas)).to eq("rgb(32, 41, 35)")
  expect(collaboration_block_geometry("Text block")).to eq(@collaboration_text_geometry)
  expect(page).to have_css("#poster-preview img[alt='Capsule image']", wait: 10)
end

When("the owner tries to delete the title block and clears its title") do
  using_session(:collaboration_owner) do
    creation_step("design")
    find("#poster-preview [aria-label='Title']").click
    find("body").send_keys(:delete)
    expect(page).to have_css("#poster-preview [aria-label='Title']", visible: true)
    creation_step("collaborate")
    fill_in "title-input", with: ""
    expect(page).to have_css("#collaboration-status", text: "Poster saved.", visible: true, wait: 10)
  end
end

Then("both editors see a visible blank title block") do
  [:collaboration_owner, :collaboration_editor].each do |session|
    using_session(session) do
      expect(page).to have_field("title-input", with: "", visible: :all, wait: 10)
      expect(page).to have_css("#poster-preview [aria-label='Title']", visible: :all)
    end
  end
end

When("the collaborator replaces the title with {string}") do |title|
  using_session(:collaboration_editor) do
    creation_step("collaborate")
    fill_in "title-input", with: title
    expect(page).to have_css("#collaboration-status", text: "Poster saved.", visible: true, wait: 10)
  end
end

Then("both editors see the title {string}") do |title|
  [:collaboration_owner, :collaboration_editor].each do |session|
    using_session(session) do
      expect(page).to have_field("title-input", with: title, visible: :all, wait: 10)
      find(".create-steps [data-show-step='design']").click
      expect(page).to have_css("#poster-preview [aria-label='Title']", text: title, visible: true)
    end
  end
end

When("the owner adds a poster text block") do
  using_session(:collaboration_owner) do
    creation_step("design")
    click_button "Add text"
    expect(page).to have_css("#poster-preview [aria-label='Text block']", wait: 10)
  end
end

When("the owner removes the selected poster text block") do
  using_session(:collaboration_owner) do
    find("body").send_keys(:delete)
    expect(page).to have_no_css("#poster-preview [aria-label='Text block']", wait: 10)
  end
end

Then("the collaborator no longer sees the poster text block") do
  using_session(:collaboration_editor) do
    expect(page).to have_no_css("#poster-preview [aria-label='Text block']", wait: 10)
  end
end

When("the collaborator writes {string} in the poster text block") do |text|
  using_session(:collaboration_editor) do
    editor = find("#poster-preview [aria-label='Text block'] .poster-text-editor")
    editor.double_click
    page.execute_script(<<~JS, editor, text)
      arguments[0].innerText = arguments[1];
      arguments[0].dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: arguments[1] }));
    JS
    expect(page).to have_css("#collaboration-status", text: "Poster saved.", visible: true, wait: 10)
  end
end

Then("the owner sees {string} in the poster text block") do |text|
  using_session(:collaboration_owner) do
    expect(page).to have_css("#poster-preview [aria-label='Text block']", text: text, wait: 10)
  end
end

When("the owner changes the poster title, theme, extra text, and geometry") do
  using_session(:collaboration_owner) do
    fill_in "title-input", with: "Shared poster title"
    creation_step("design")
    select "Night", from: "Theme"
    click_button "Add message"
    text_block = find("#poster-preview [aria-label='Text block']")
    text_block.double_click
    page.execute_script("arguments[0].firstChild.data = arguments[1]; arguments[0].dispatchEvent(new Event('input', { bubbles: true })); arguments[0].blur()", text_block, "Shared extra text")
    drag_poster_element(find("#poster-preview [aria-label='Text block']"), 15, 10)
    @collaboration_text_geometry = collaboration_block_geometry("Text block")
    expect(@collaboration_text_geometry).not_to eq(["12%", "78%"])
  end
end

When("the owner uploads an image to the poster") do
  using_session(:collaboration_owner) do
    attach_file "capsule-images", Rails.root.join("spec/fixtures/files/capsule.png"), visible: false
    expect(page).to have_css("#poster-preview img[alt='Capsule image']", wait: 10)
  end
end

Then("the collaborator sees the shared poster and image") do
  using_session(:collaboration_editor) { expect_shared_collaboration_poster }
end

When("the collaborator reloads the shared draft") do
  using_session(:collaboration_editor) do
    visit "/create.html?id=#{@collaboration_capsule.id}"
    wait_for_collaboration
  end
end

When("the owner adds a recipient and seals the shared draft") do
  @collaboration_recipient_email = "poster-recipient@example.test"
  using_session(:collaboration_owner) do
    creation_step("deliver")
    fill_in "Recipient email", with: @collaboration_recipient_email
    click_button "Add recipient"
    expect(page).to have_content(@collaboration_recipient_email)
    set_unlock_time(1.day.from_now)
    expect(find_button("Schedule sealing")).not_to be_disabled
    click_button "Schedule sealing"
    expect(page).to have_content("will seal automatically", wait: 10)
  end
  @collaboration_capsule.reload.update!(seal_at: 1.second.ago)
  DueCapsuleSealer.run_once
end

Then("the sealed capsule sends the recipient output") do
  recipient = @collaboration_capsule.reload.recipients.find_by!(email: @collaboration_recipient_email)
  expect(recipient.sealed_sent_at).to be_present
  mail = ActionMailer::Base.deliveries.reverse.find { |delivery| delivery.to == [@collaboration_recipient_email] }
  expect(mail.subject).to eq("A FutureMe capsule is waiting for you")
end
