require "socket"
require "timeout"

module CollaborationBrowserTest
  GATEWAY_PORT = 3001

  module_function

  def free_port
    server = TCPServer.new("127.0.0.1", 0)
    server.addr[1]
  ensure
    server&.close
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
  Capybara.server_port = CollaborationBrowserTest.free_port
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
  expect(page).to have_content(email)
end

def wait_for_collaboration
  expect(page).to have_current_path(/create\.html/)
  expect(page).to have_css("#collaboration-status", text: /Message collaboration (connected|saved)/, visible: true, wait: 10)
  expect(find_field("message-input")).not_to be_disabled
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
  end

  expect(@collaboration_capsule.capsule_editors.where(user: @collaboration_editor)).to exist
  expect(invitation.reload.accepted_at).to be_present
end

When("the owner changes the shared message to {string}") do |message|
  using_session(:collaboration_owner) do
    fill_in "message-input", with: message
    expect(page).to have_css("#collaboration-status", text: "Message saved.", visible: true, wait: 10)
  end
end

When("the collaborator changes the shared message to {string}") do |message|
  using_session(:collaboration_editor) do
    fill_in "message-input", with: message
    expect(page).to have_css("#collaboration-status", text: "Message saved.", visible: true, wait: 10)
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
    unlock_at = find("#unlock-at")
    page.execute_script("arguments[0].value = arguments[1]; arguments[0].dispatchEvent(new Event('input', { bubbles: true }))", unlock_at, 1.day.from_now.strftime("%Y-%m-%dT%H:%M"))
    click_button "Seal the capsule"
    expect(page).to have_current_path(/capsule\.html/, wait: 10)
  end
  expect(@collaboration_capsule.reload).not_to be_draft
end

Then("the collaborator can no longer persist {string}") do |message|
  using_session(:collaboration_editor) do
    fill_in "message-input", with: message
    expect(page).to have_css("#collaboration-status", text: /Message collaboration (stopped|is disconnected)/, visible: true, wait: 10)
  end
  expect(@collaboration_capsule.reload.message).not_to eq(message)
end
