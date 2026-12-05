# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[7.1].define(version: 2026_12_05_181000) do
  # These are extensions that must be enabled in order to support this database
  enable_extension "plpgsql"

  create_table "active_storage_attachments", force: :cascade do |t|
    t.string "name", null: false
    t.string "record_type", null: false
    t.bigint "record_id", null: false
    t.bigint "blob_id", null: false
    t.datetime "created_at", null: false
    t.index ["blob_id"], name: "index_active_storage_attachments_on_blob_id"
    t.index ["record_type", "record_id", "name", "blob_id"], name: "index_active_storage_attachments_uniqueness", unique: true
  end

  create_table "active_storage_blobs", force: :cascade do |t|
    t.string "key", null: false
    t.string "filename", null: false
    t.string "content_type"
    t.text "metadata"
    t.string "service_name", null: false
    t.bigint "byte_size", null: false
    t.string "checksum"
    t.datetime "created_at", null: false
    t.index ["key"], name: "index_active_storage_blobs_on_key", unique: true
  end

  create_table "active_storage_variant_records", force: :cascade do |t|
    t.bigint "blob_id", null: false
    t.string "variation_digest", null: false
    t.index ["blob_id", "variation_digest"], name: "index_active_storage_variant_records_uniqueness", unique: true
  end

  create_table "capsule_activities", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.bigint "user_id", null: false
    t.jsonb "preview", default: {}, null: false
    t.integer "draft_version", null: false
    t.datetime "updated_at", null: false
    t.index ["capsule_id", "user_id"], name: "index_capsule_activities_on_capsule_id_and_user_id", unique: true
    t.index ["capsule_id"], name: "index_capsule_activities_on_capsule_id"
    t.index ["user_id"], name: "index_capsule_activities_on_user_id"
  end

  create_table "capsule_collaboration_documents", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.binary "state", null: false
    t.bigint "revision", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["capsule_id"], name: "index_capsule_collaboration_documents_on_capsule_id", unique: true
  end

  create_table "capsule_editor_leases", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.bigint "user_id", null: false
    t.string "connection_id", null: false
    t.datetime "expires_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["capsule_id", "user_id", "expires_at"], name: "idx_on_capsule_id_user_id_expires_at_58a6768bdc"
    t.index ["capsule_id"], name: "index_capsule_editor_leases_on_capsule_id"
    t.index ["connection_id"], name: "index_capsule_editor_leases_on_connection_id", unique: true
    t.index ["user_id"], name: "index_capsule_editor_leases_on_user_id"
  end

  create_table "capsule_editors", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.bigint "user_id", null: false
    t.index ["capsule_id", "user_id"], name: "index_capsule_editors_on_capsule_id_and_user_id", unique: true
    t.index ["capsule_id"], name: "index_capsule_editors_on_capsule_id"
    t.index ["user_id"], name: "index_capsule_editors_on_user_id"
  end

  create_table "capsule_invitations", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.string "email", null: false
    t.datetime "accepted_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["capsule_id"], name: "index_capsule_invitations_on_capsule_id"
  end

  create_table "capsule_messages", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.bigint "user_id", null: false
    t.text "body", default: "", null: false
    t.boolean "shared", default: false, null: false
    t.integer "lock_version", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["capsule_id", "user_id"], name: "index_capsule_messages_on_capsule_id_and_user_id", unique: true
    t.index ["user_id"], name: "index_capsule_messages_on_user_id"
  end

  create_table "capsule_recipients", force: :cascade do |t|
    t.bigint "capsule_id", null: false
    t.string "email", null: false
    t.datetime "sealed_sent_at"
    t.datetime "unlocked_sent_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.datetime "reminder_sent_at"
    t.boolean "notification_only", default: false, null: false
    t.datetime "reminder_due_at"
    t.index ["capsule_id", "email"], name: "index_capsule_recipients_on_capsule_id_and_email", unique: true
    t.index ["capsule_id"], name: "index_capsule_recipients_on_capsule_id"
  end

  create_table "capsules", force: :cascade do |t|
    t.string "title", null: false
    t.text "message", null: false
    t.datetime "unlock_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.jsonb "design", default: {}, null: false
    t.bigint "user_id"
    t.integer "lock_version", default: 0, null: false
    t.boolean "draft", default: false, null: false
    t.string "creation_request_id"
    t.datetime "seal_at"
    t.datetime "opened_at"
    t.index ["seal_at"], name: "index_capsules_on_seal_at"
    t.index ["user_id", "creation_request_id"], name: "index_capsules_on_user_id_and_creation_request_id", unique: true, where: "(creation_request_id IS NOT NULL)"
    t.index ["user_id"], name: "index_capsules_on_user_id"
  end

  create_table "users", force: :cascade do |t|
    t.string "email_address", null: false
    t.string "password_digest"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "role", default: "user", null: false
    t.string "google_uid"
    t.index ["email_address"], name: "index_users_on_email_address", unique: true
    t.index ["google_uid"], name: "index_users_on_google_uid", unique: true
    t.check_constraint "role::text = ANY (ARRAY['user'::character varying::text, 'admin'::character varying::text])", name: "users_valid_role"
  end

  add_foreign_key "active_storage_attachments", "active_storage_blobs", column: "blob_id"
  add_foreign_key "active_storage_variant_records", "active_storage_blobs", column: "blob_id"
  add_foreign_key "capsule_activities", "capsules", on_delete: :cascade
  add_foreign_key "capsule_activities", "users", on_delete: :cascade
  add_foreign_key "capsule_collaboration_documents", "capsules", on_delete: :cascade
  add_foreign_key "capsule_editor_leases", "capsules", on_delete: :cascade
  add_foreign_key "capsule_editor_leases", "users", on_delete: :cascade
  add_foreign_key "capsule_editors", "capsules", on_delete: :cascade
  add_foreign_key "capsule_editors", "users", on_delete: :cascade
  add_foreign_key "capsule_invitations", "capsules", on_delete: :cascade
  add_foreign_key "capsule_messages", "capsules"
  add_foreign_key "capsule_messages", "users"
  add_foreign_key "capsule_recipients", "capsules"
  add_foreign_key "capsules", "users"
end
