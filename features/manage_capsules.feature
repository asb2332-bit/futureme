Feature: Manage capsules access
  Scenario: Guests cannot manage capsules
    When I visit the new capsule page as a guest
    Then I am told to log in before managing capsules
