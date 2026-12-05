@personal_messages @allow-rescue
Feature: Personal messages in a shared capsule
  Scenario: Collaborators show and hide their own message sections
    Given two collaborators open the same draft in separate test sessions
    When the owner writes a personal message and the collaborator writes another
    Then each collaborator can see only their own personal message
    When the owner shows their message to collaborators
    Then the collaborator can read the owner's message in its own section
    And the collaborator's personal preview shows only their own message
    When the owner hides their message from collaborators
    Then the collaborator can see only their own message again
