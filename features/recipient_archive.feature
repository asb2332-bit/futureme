Feature: Recipient archive access
  Scenario: A recipient retains an opened capsule until its owner deletes it
    Given an owner has shared an unlocked capsule with a recipient
    When the recipient opens the shared capsule
    Then the capsule appears in the recipient's opened archive
    When the owner deletes the capsule
    And the recipient refreshes their archive
    Then the deleted capsule is absent from the recipient's archive
