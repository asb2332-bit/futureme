@collaboration
Feature: Live draft collaboration
  Scenario: Accepted collaborators share, persist, and seal a draft
    Given an owner and accepted collaborator are signed in to a shared draft
    When the owner changes the shared message to "Owner writes first"
    Then the collaborator sees "Owner writes first" in the shared message
    When the collaborator changes the shared message to "Collaborator writes back"
    Then the owner sees "Collaborator writes back" in the shared message
    And the shared message is persisted as "Collaborator writes back"
    When the owner seals the shared draft
    Then the collaborator can no longer persist "Blocked after seal"

  Scenario: Collaborators share a poster, upload, reload, and seal delivery
    Given an owner and accepted collaborator are signed in to a shared draft
    When the owner changes the poster title, theme, extra text, and geometry
    And the owner uploads an image to the poster
    Then the collaborator sees the shared poster and image
    When the collaborator reloads the shared draft
    Then the collaborator sees the shared poster and image
    When the owner adds a recipient and seals the shared draft
    Then the sealed capsule sends the recipient output

  Scenario: A title block survives clearing and deleting attempts
    Given an owner and accepted collaborator are signed in to a shared draft
    When the owner tries to delete the title block and clears its title
    Then both editors see a visible blank title block
    When the collaborator replaces the title with "A restored title"
    Then both editors see the title "A restored title"

  Scenario: Collaborators retain line breaks in a poster text block
    Given an owner and accepted collaborator are signed in to a shared draft
    When the owner adds a poster text block
    And the collaborator writes "First line\nSecond line" in the poster text block
    Then the owner sees "First line\nSecond line" in the poster text block

  Scenario: Removing a poster text block is shared
    Given an owner and accepted collaborator are signed in to a shared draft
    When the owner adds a poster text block
    And the owner removes the selected poster text block
    Then the collaborator no longer sees the poster text block

  Scenario: Invite someone after writing a title
    Given I am a registered user who is logged in
    When I visit FutureMe
    And I visit the new capsule page
    Then I see "Set up your capsule."
    When I fill in the title field with "Group letter"
    And I fill in "Collaborator email" with "writer@example.com"
    And I click "Add collaborator"
    Then I see "Invited"
    When I click "Design"
    And I attach an audio file
    Then I can play the selected audio
    When I click "Next: Deliver →"
    And I click "In 1 month"
    Then I see "Group letter" within the delivery review
