class CreateCapsuleMessages < ActiveRecord::Migration[7.1]
  def change
    create_table :capsule_messages do |t|
      t.references :capsule, null: false, foreign_key: true, index: false
      t.references :user, null: false, foreign_key: true
      t.text :body, null: false, default: ""
      t.boolean :shared, null: false, default: false
      t.integer :lock_version, null: false, default: 0
      t.timestamps
    end

    add_index :capsule_messages, %i[capsule_id user_id], unique: true
  end
end
