def recipient_archive_login(user)
  visit "/login"
  fill_in "Email", with: user.email_address
  fill_in "Password", with: "a-secure-password"
  click_button "Log in"
  expect(page).to have_css(".account-name[title='#{user.email_address}']", wait: 10)
end

Given("an owner has shared an unlocked capsule with a recipient") do
  @recipient_archive_owner = User.create!(email_address: "archive-owner@example.com", password: "a-secure-password")
  @recipient_archive_recipient = User.create!(email_address: "archive-recipient@example.com", password: "a-secure-password")
  @recipient_archive_capsule = @recipient_archive_owner.capsules.create!(title: "A shared memory", message: "For later", unlock_at: 1.day.from_now)
  @recipient_archive_capsule.update_column(:unlock_at, 1.minute.ago)
  @recipient_archive_capsule.recipients.create!(email: @recipient_archive_recipient.email_address)
end

When("the recipient opens the shared capsule") do
  using_session(:recipient_archive_recipient) do
    recipient_archive_login(@recipient_archive_recipient)
    visit "/archive.html"
    expect(page).to have_text(@recipient_archive_capsule.title, wait: 10)
    click_link @recipient_archive_capsule.title
    expect(page).to have_css(".opened-capsule", wait: 10)
  end
end

Then("the capsule appears in the recipient's opened archive") do
  expect(@recipient_archive_capsule.reload.opened_at).to be_present
  using_session(:recipient_archive_recipient) do
    visit "/archive.html"
    expect(page).to have_css(".timeline.opened", text: @recipient_archive_capsule.title, wait: 10)
  end
end

When("the owner deletes the capsule") do
  using_session(:recipient_archive_owner) do
    recipient_archive_login(@recipient_archive_owner)
    visit "/archive.html"
    expect(page).to have_text(@recipient_archive_capsule.title, wait: 10)
    find("[data-delete-capsule='#{@recipient_archive_capsule.id}']", wait: 10).click
    find("#confirm-delete-capsule").click
    expect(page).to have_no_css("[data-delete-capsule='#{@recipient_archive_capsule.id}']", wait: 10)
  end
end

When("the recipient refreshes their archive") do
  using_session(:recipient_archive_recipient) { visit "/archive.html" }
end

Then("the deleted capsule is absent from the recipient's archive") do
  using_session(:recipient_archive_recipient) do
    expect(page).to have_no_text(@recipient_archive_capsule.title, wait: 10)
  end
end
