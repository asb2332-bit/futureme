class Api::CapsuleMediaController < ApplicationController
  before_action :require_login
  before_action :set_capsule

  def index
    manifest = @capsule.with_lock { media_manifest if authorized_draft? }
    return head :not_found unless manifest

    render json: manifest
  end

  def create
    kind = params[:kind].to_s
    file = params[:file]
    return render json: { errors: { kind: ["must be image, audio, or video"] } }, status: :unprocessable_entity unless media_names.key?(kind)
    return render json: { errors: { file: ["is required"] } }, status: :unprocessable_entity unless file.respond_to?(:tempfile)

    detected_type = Marcel::MimeType.for(file.tempfile, name: file.original_filename, declared_type: file.content_type)
    unless detected_type&.start_with?("#{kind}/") && file.content_type&.start_with?("#{kind}/")
      return render json: { errors: { kind => ["must be a #{kind}"] } }, status: :unprocessable_entity
    end
    if file.size > Capsule::MAX_MEDIA_SIZE
      return render json: { errors: { kind => ["must be 2 MB or smaller"] } }, status: :unprocessable_entity
    end

    descriptor = nil
    upload_key = ActiveStorage::Blob.generate_unique_secure_token
    begin
      Capsule.no_touching do
        @capsule.with_lock do
          authorize_draft!
          require_active_lease!
          if media_byte_size + file.size > Capsule::MAX_MEDIA_SIZE
            render json: { errors: { base: ["uploaded media must be 2 MB or smaller in total"] } }, status: :unprocessable_entity
            raise ActiveRecord::Rollback
          end

          file.tempfile.rewind
          # Marcel already verified this media; avoid an analyzer job touching the capsule after commit.
          blob = ActiveStorage::Blob.create_and_upload!(key: upload_key, io: file.tempfile, filename: file.original_filename, content_type: detected_type, metadata: { analyzed: true }, identify: false)
          attachment = ActiveStorage::Attachment.create!(record: @capsule, name: media_names.fetch(kind), blob: blob)
          descriptor = media_descriptor(attachment, kind)
        end
      end
    rescue StandardError
      delete_failed_upload(upload_key)
      raise
    end
    render json: descriptor, status: :created unless performed?
  end

  def destroy
    blob = nil
    Capsule.no_touching do
      @capsule.with_lock do
        authorize_draft!
        require_active_lease!
        attachment, = media_attachments.find { |candidate, _kind| candidate.id.to_s == params[:id].to_s }
        raise ActiveRecord::RecordNotFound unless attachment

        blob = attachment.blob
        attachment.delete
      end
    end
    purge_unreferenced_blob(blob.id) if blob
    head :no_content unless performed?
  end

  private

  def set_capsule
    @capsule = Capsule.find(params[:capsule_id])
  end

  def authorized_draft?
    @capsule.draft? && (@capsule.user_id == current_user.id || @capsule.capsule_editors.exists?(user_id: current_user.id))
  end

  def authorize_draft!
    return if authorized_draft?

    raise ActiveRecord::RecordNotFound
  end

  def require_active_lease!
    return if @capsule.user_id == current_user.id || @capsule.capsule_editor_leases.active.exists?(user_id: current_user.id)

    render json: { error: "An active collaboration session is required." }, status: :forbidden
    raise ActiveRecord::Rollback
  end

  def media_names
    { "image" => :images, "audio" => :audio, "video" => :video }
  end

  def media_attachments
    media_names.flat_map { |kind, name| @capsule.public_send(name).attachments.includes(:blob).map { |attachment| [attachment, kind] } }
      .sort_by { |attachment, _kind| attachment.id }
  end

  def media_manifest
    media_attachments.map { |attachment, kind| media_descriptor(attachment, kind) }
  end

  def media_descriptor(attachment, kind)
    { id: attachment.id, kind: kind, size: attachment.blob.byte_size, url: rails_blob_url(attachment.blob) }
  end

  def media_byte_size
    @capsule.images.blobs.sum(&:byte_size) + @capsule.audio.blobs.sum(&:byte_size) + @capsule.video.blobs.sum(&:byte_size) + @capsule.documents.blobs.sum(&:byte_size)
  end

  def delete_failed_upload(key)
    return if ActiveStorage::Blob.exists?(key: key)

    ActiveStorage::Blob.service.delete(key)
  rescue StandardError => error
    Rails.logger.error("Failed to remove rolled-back media upload #{key}: #{error.class}")
  end

  def purge_unreferenced_blob(blob_id)
    blob = ActiveStorage::Blob.find_by(id: blob_id)
    return unless blob && !ActiveStorage::Attachment.exists?(blob_id: blob.id)

    blob.purge # Active Storage rescues a foreign-key race with a new attachment.
  end
end
