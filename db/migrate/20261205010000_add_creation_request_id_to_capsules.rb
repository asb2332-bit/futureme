class AddCreationRequestIdToCapsules < ActiveRecord::Migration[7.1]
  def change
    add_column :capsules, :creation_request_id, :string
    add_index :capsules, [:user_id, :creation_request_id], unique: true, where: "creation_request_id IS NOT NULL"
  end
end
