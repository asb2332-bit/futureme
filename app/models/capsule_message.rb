class CapsuleMessage < ApplicationRecord
  belongs_to :capsule
  belongs_to :user

  validates :body, length: { maximum: 10_000 }

  def contribution
    { author: user.account_name, body: body }
  end
end
