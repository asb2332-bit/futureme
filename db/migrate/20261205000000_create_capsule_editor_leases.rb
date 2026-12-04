class CreateCapsuleEditorLeases < ActiveRecord::Migration[7.1]
  def change
    create_table :capsule_editor_leases do |t|
      t.references :capsule, null: false, foreign_key: { on_delete: :cascade }
      t.references :user, null: false, foreign_key: { on_delete: :cascade }
      t.string :connection_id, null: false
      t.datetime :expires_at, null: false
      t.timestamps
    end

    add_index :capsule_editor_leases, :connection_id, unique: true
    add_index :capsule_editor_leases, [:capsule_id, :user_id, :expires_at]
  end
end
