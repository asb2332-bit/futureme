class AddSealAtToCapsules < ActiveRecord::Migration[7.1]
  def change
    add_column :capsules, :seal_at, :datetime
    add_index :capsules, :seal_at
  end
end
