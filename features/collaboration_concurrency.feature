@collaboration
Feature: Live draft collaboration connection limits
  Scenario: Three distinct collaborators may join a draft at once
    Given a draft owner and four accepted collaborators exist
    When the owner, three distinct collaborators, and a duplicate tab for the first collaborator open the draft
    Then the owner and three distinct collaborators are connected to the draft
    But the fourth distinct collaborator is rejected from the draft
    When the first collaborator closes both of their draft tabs
    Then the fourth distinct collaborator can connect to the draft

  Scenario: Four connected accounts merge simultaneous title edits
    Given a draft owner and four accepted collaborators exist
    When the owner, three distinct collaborators, and a duplicate tab for the first collaborator open the draft
    And the connected accounts and duplicate tab edit the title at the same time
    Then every connected account sees all title edits
