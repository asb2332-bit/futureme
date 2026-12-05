class CapsuleEditorLease < ApplicationRecord
  belongs_to :capsule
  belongs_to :user

  validates :connection_id, :expires_at, presence: true

  scope :active, -> { where("expires_at > ?", Time.current) }
end
