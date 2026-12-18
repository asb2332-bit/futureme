@collaboration
Feature: Time capsules
  As someone preserving a meaningful memory
  I want to schedule a message for a future date
  So that it is revealed at the right time

  Background:
    Given I am a registered user who is logged in

  Scenario: Manage delivery recipients
    When I visit FutureMe
    And I visit the new capsule page
    And I click "Continue alone"
    And I fill in the title field with "Shared capsule"
    Then I can manage delivery recipients

  Scenario: View multiple capsules
    Given I have capsules titled "First capsule" and "Second capsule"
    When I visit FutureMe
    Then I see "First capsule"
    And I see "Second capsule"

  Scenario: View drafts as editable envelopes
    Given I have a draft titled "Editable draft"
    When I visit FutureMe
    Then I see "Drafts"
    And the draft titled "Editable draft" is an editable envelope

  Scenario: View a locked capsule
    Given a capsule titled "Birthday wishes" unlocks tomorrow with the message "Happy birthday from all of us!"
    When I visit FutureMe
    And I open "Birthday wishes"
    Then I see "Birthday wishes"
    And I see "This capsule is locked"
    And I do not see "Happy birthday from all of us!"

  Scenario: View an unlocked capsule
    Given a capsule titled "A note from last year" unlocked yesterday with the message "Keep believing in yourself."
    When I visit FutureMe
    And I open "A note from last year"
    Then I see "A note from last year"
    And I see "Keep believing in yourself."

  Scenario: Reject an invalid capsule
    When I visit FutureMe
    And I visit the new capsule page
    And I click "Continue alone"
    Then I cannot continue without a title
