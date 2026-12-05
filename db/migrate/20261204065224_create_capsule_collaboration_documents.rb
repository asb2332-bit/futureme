class CreateCapsuleCollaborationDocuments < ActiveRecord::Migration[7.1]
  def change
    create_table :capsule_collaboration_documents do |t|
      t.references :capsule, null: false, index: { unique: true }, foreign_key: { on_delete: :cascade }
      t.binary :state, null: false
      t.bigint :revision, null: false, default: 0
      t.timestamps
    end
  end
end
