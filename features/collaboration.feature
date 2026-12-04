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
