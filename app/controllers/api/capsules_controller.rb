class Api::CapsulesController < ApplicationController
  IDEMPOTENCY_KEY = /\A[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z/i

  before_action :require_login

  before_action :set_capsule, only: %i[show open update destroy schedule_seal cancel_seal]

  def index
    capsules = accessible_capsules.order(created_at: :desc)

    capsules_as_json = capsules.map do |capsule|
      capsule_json(capsule)
    end

    render json: capsules_as_json
  end

  def create
    request_key = idempotency_key
    return if performed?
    return create_capsule unless request_key

    current_user.with_lock do
      existing = current_user.capsules.find_by(creation_request_id: request_key)
      if existing
        render json: capsule_json(existing), status: :ok, location: api_capsule_url(existing)
      else
        create_capsule(request_key: request_key)
      end
    end
  rescue ActiveRecord::RecordNotUnique
    existing = current_user.capsules.find_by(creation_request_id: request_key)
    raise unless existing

    render json: capsule_json(existing), status: :ok, location: api_capsule_url(existing)
  end

  private def create_capsule(request_key: nil)
    if current_user.capsules.count >= 5
      return render json: { errors: { base: ["You can only create up to 5 capsules."] } }, status: :unprocessable_entity
    end

    return render json: { error: "Unsupported file type. Attach images, audio, or video." }, status: :unprocessable_entity if params[:capsule]&.key?(:document_signed_ids)
    submitted_data = capsule_params
    emails = recipient_emails(submitted_data)
    return if performed?
    image_signed_ids = submitted_data.delete(:image_signed_ids)
    submitted_data.delete(:removed_attachment_ids)
    audio_signed_ids = signed_ids(submitted_data, :audio)
    video_signed_ids = signed_ids(submitted_data, :video)
    remote_image_urls = submitted_data.delete(:remote_image_urls)
    submitted_data[:design] = (submitted_data[:design]&.to_h || {}).merge("remote_image_urls" => remote_image_urls) if remote_image_urls.present?
    submitted_data[:creation_request_id] = request_key if request_key
    @capsule = current_user.capsules.new(submitted_data)
    @capsule.images.attach(image_signed_ids) if image_signed_ids.present?
    @capsule.audio.attach(audio_signed_ids) if audio_signed_ids.any?
    @capsule.video.attach(video_signed_ids) if video_signed_ids.any?
    Array(emails).each { |email| @capsule.recipients.build(email: email) }

    saved = Capsule.transaction do
      next false unless @capsule.save

      CapsuleNotifications.add_participants(@capsule) unless @capsule.draft?
      true
    end
    if saved
      CapsuleNotifications.deliver_pending(@capsule.notification_recipients) unless @capsule.draft?
      capsule_data = capsule_json(@capsule)
      capsule_url = api_capsule_url(@capsule)

      render json: capsule_data, status: :created, location: capsule_url
    else
      validation_errors = @capsule.errors.to_hash(full_messages: true)

      render json: { errors: validation_errors }, status: :unprocessable_entity
    end
  end

  def show
    editing = params[:editing] == "true"
    return head :not_found if editing && (!@capsule.draft? || !accessible_capsules.exists?(@capsule.id))
    capsule_data = capsule_json(@capsule, include_message: editing || @capsule.unlocked?)
    capsule_data[:owner] = @capsule.user_id == current_user.id
    capsule_data[:owner_name] = @capsule.user&.account_name
    if editing
      capsule_data[:owner_email] = @capsule.user&.email_address
      capsule_data[:collaborators] = @capsule.capsule_invitations.map { |invitation| { id: invitation.id, email: invitation.email, accepted: invitation.accepted_at.present? } }
    end
    if editing && @capsule.user_id == current_user.id
      capsule_data[:recipient_emails] = @capsule.recipients.pluck(:email)
    end
    if editing
      capsule_data[:media_byte_size] = capsule_data.fetch(:media_attachments, []).sum { |attachment| attachment[:size] }
    end

    render json: capsule_data
  end

  def open
    return head :forbidden if @capsule.draft? || @capsule.locked? || @capsule.user_id == current_user.id

    @capsule.with_lock { @capsule.update!(opened_at: Time.current) unless @capsule.opened_at }
    render json: capsule_json(@capsule, include_message: true)
  end

  def schedule_seal
    @capsule.with_lock do
      return render json: { error: "Only the owner can schedule sealing." }, status: :forbidden unless @capsule.user_id == current_user.id
      seal_at = Time.zone.parse(params[:seal_at].to_s)
      return render json: { errors: { seal_at: ["must be a valid time"] } }, status: :unprocessable_entity unless seal_at
      return render json: { error: "This capsule has already been sealed." }, status: :conflict unless @capsule.draft?
      return render json: { error: "This capsule is already scheduled to seal." }, status: :conflict if @capsule.seal_at
      return render json: { errors: { seal_at: ["must be at least five minutes from now and before the unlock time"] } }, status: :unprocessable_entity unless seal_at >= 5.minutes.from_now && CapsuleSealer.schedulable?(@capsule, at: seal_at)

      @capsule.update!(seal_at: seal_at)
    end
    render json: { seal_at: @capsule.seal_at }
  end

  def cancel_seal
    @capsule.with_lock do
      return render json: { error: "Only the owner can cancel scheduled sealing." }, status: :forbidden unless @capsule.user_id == current_user.id
      return render json: { error: "This capsule is not scheduled to seal." }, status: :unprocessable_entity unless @capsule.draft? && @capsule.seal_at

      @capsule.update!(seal_at: nil)
    end
    head :no_content
  end

  def update
    @capsule.with_lock do
      return render json: { error: "A sealed capsule cannot be edited." }, status: :conflict unless @capsule.draft?
      if @capsule.user_id != current_user.id
        raise ActiveRecord::RecordNotFound unless @capsule.draft? && @capsule.capsule_editors.exists?(user: current_user)
        if params[:capsule]&.key?(:draft) && ActiveModel::Type::Boolean.new.cast(params.dig(:capsule, :draft)) != true
          return render json: { error: "Only the owner can seal a capsule." }, status: :forbidden
        end
        return render json: { error: "Reload before editing again." }, status: :conflict if params.dig(:capsule, :lock_version).nil?
      end
      version = params.dig(:capsule, :lock_version)
      if version.present? && version.to_s != @capsule.lock_version.to_s && !(@capsule.user_id == current_user.id && delivery_settings_submitted?)
        return render json: { error: "Another editor may have saved changes. Reload before editing again." }, status: :conflict
      end
      if @capsule.user_id != current_user.id && delivery_settings_submitted?
        return render json: { error: "Only the owner can change delivery settings." }, status: :forbidden
      end
      update_capsule
      raise ActiveRecord::Rollback unless response.successful?
    end
    CapsuleNotifications.deliver_pending(@capsule.notification_recipients) if response.successful? && !@capsule.draft?
  end

  private def update_capsule
    if collaboration_draft? && params.dig(:capsule, :draft).to_s == "false"
      return render json: { error: "Shared capsules seal automatically after the five-minute notice." }, status: :conflict
    end
    if @capsule.seal_at && delivery_settings_submitted?
      return render json: { error: "Cancel scheduled sealing before changing delivery settings." }, status: :conflict
    end
    if collaboration_draft? && collaboration_content_submitted?
      return render json: { error: "This shared draft is edited through collaboration; reload instead of submitting the poster." }, status: :conflict
    end
    return render json: { error: "Unsupported file type. Attach images, audio, or video." }, status: :unprocessable_entity if params[:capsule]&.key?(:document_signed_ids)
    submitted_data = capsule_params
    if submitted_data[:draft] && !@capsule.draft?
      return render json: { error: "A sealed capsule cannot become a draft." }, status: :unprocessable_entity
    end
    emails = recipient_emails(submitted_data)
    return if performed?
    uploads = {
      images: Array(submitted_data.delete(:image_signed_ids)),
      audio: signed_ids(submitted_data, :audio),
      video: signed_ids(submitted_data, :video)
    }
    removed_ids = Array(submitted_data.delete(:removed_attachment_ids)).map(&:to_s)
    attachments = %i[images audio video].to_h { |name| [name, @capsule.public_send(name).attachments.includes(:blob).order(:id).to_a] }
    unless (removed_ids - attachments.values.flatten.map { |attachment| attachment.id.to_s }).empty?
      return render json: { errors: { base: ["Invalid attachment"] } }, status: :unprocessable_entity
    end

    @capsule.assign_attributes(submitted_data)
    attachments.each do |name, existing|
      retained = existing.reject { |attachment| removed_ids.include?(attachment.id.to_s) }.map(&:blob)
      @capsule.public_send("#{name}=", retained + uploads[name]) if retained.size != existing.size || uploads[name].any?
    end

    @capsule.updated_at = Time.current
    if @capsule.save
      unless emails.nil?
        @capsule.recipients.where.not(email: emails).destroy_all
        existing = @capsule.recipients.pluck(:email)
        @capsule.recipients.create!((emails - existing).map { |email| { email: email } })
      end
      CapsuleNotifications.add_participants(@capsule) unless @capsule.draft?
      render json: capsule_json(@capsule.reload, include_message: true)
    else
      render json: { errors: @capsule.errors.to_hash(full_messages: true) }, status: :unprocessable_entity
    end
  end

  def destroy
    media = @capsule.images.blobs.to_a + @capsule.audio.blobs.to_a + @capsule.video.blobs.to_a
    @capsule.destroy!
    media.each(&:purge)
    head :no_content
  end

  private

  def set_capsule
    capsule_id = params[:id] || params[:capsule_id]
    scope = action_name == "destroy" ? current_user.capsules : accessible_capsules
    @capsule = scope.find_by(id: capsule_id)
    if !@capsule && %w[show open].include?(action_name)
      @capsule = Capsule.joins(:recipients).where(capsule_recipients: { email: current_user.email_address, id: Array(session[:verified_capsule_recipient_ids]) }).find_by(id: capsule_id)
    end
    raise ActiveRecord::RecordNotFound unless @capsule
  end

  def accessible_capsules
    owned_or_editable = Capsule.where(user_id: current_user.id)
      .or(Capsule.where(draft: true, id: CapsuleEditor.where(user_id: current_user.id).select(:capsule_id)))
    recipient_capsule_ids = CapsuleRecipient.where(email: current_user.email_address, notification_only: false).select(:capsule_id)

    owned_or_editable.or(Capsule.where(draft: false, id: recipient_capsule_ids))
  end

  def capsule_params
    submitted_capsule = params.require(:capsule)

    submitted_capsule.permit(:draft, :title, :message, :unlock_at, :audio_signed_id, :video_signed_id,
      image_signed_ids: [], audio_signed_ids: [], video_signed_ids: [], removed_attachment_ids: [], remote_image_urls: [], recipient_emails: [], design: {})
  end

  def idempotency_key
    key = request.headers["Idempotency-Key"]
    return nil if key.nil?

    key = key.strip
    unless IDEMPOTENCY_KEY.match?(key) && ActiveModel::Type::Boolean.new.cast(params.dig(:capsule, :draft))
      render json: { errors: { base: ["Idempotency-Key must be a UUID for draft creation."] } }, status: :unprocessable_entity
      return nil
    end
    key.downcase
  end

  def recipient_emails(data)
    return nil unless data.key?(:recipient_emails)
    if @capsule && @capsule.user_id != current_user.id
      render json: { error: "Only the owner can change delivery recipients." }, status: :forbidden
      return nil
    end
    emails = data.delete(:recipient_emails).map { |email| email.to_s.strip.downcase }.uniq
    if emails.size > 20 || emails.any? { |email| email.length > 254 || !URI::MailTo::EMAIL_REGEXP.match?(email) }
      render json: { errors: { recipient_emails: ["Enter valid recipient email addresses (maximum 20)."] } }, status: :unprocessable_entity
      return nil
    end
    emails
  end

  def signed_ids(data, name)
    Array(data.delete("#{name}_signed_ids")) + Array(data.delete("#{name}_signed_id"))
  end

  def capsule_json(capsule, include_message: false)
    unlocked = capsule.unlocked?
    design = public_design(capsule.design)
    message = nil
    image_urls = []
    audio_url = nil
    video_url = nil

    if include_message
      message = capsule.message
      design["sealed_blocks"] = capsule.design.fetch("sealed_blocks", [])
      %w[schema blocks deleted].each { |key| design[key] = capsule.design[key] if capsule.design.key?(key) }
      image_urls = Array(capsule.design["remote_image_urls"]) + capsule.images.attachments.includes(:blob).order(:id).map { |attachment| rails_blob_url(attachment.blob) }
      audio_url = capsule.audio.attachments.includes(:blob).order(:id).map { |attachment| rails_blob_url(attachment.blob) }
      video_url = capsule.video.attachments.includes(:blob).order(:id).map { |attachment| rails_blob_url(attachment.blob) }
    end

    data = {
      id: capsule.id,
      draft: capsule.draft?,
      owner: capsule.user_id == current_user.id,
      lock_version: capsule.lock_version,
      contents: { notes: Array(capsule.design["sealed_blocks"]).count { |block| block.is_a?(Hash) && block["text"].present? }, photos: capsule.images.count + Array(capsule.design["remote_image_urls"]).size, audio: capsule.audio.count, video: capsule.video.count },
      title: capsule.title,
      unlock_at: capsule.unlock_at,
      opened: capsule.opened_at.present?,
      opened_at: capsule.opened_at,
      seal_at: capsule.seal_at,
      created_at: capsule.created_at,
      locked: !unlocked,
      message: message,
      documents: include_message ? capsule.documents.blobs.map { |blob| { name: blob.filename.to_s, size: blob.byte_size, url: rails_blob_url(blob, disposition: "attachment") } } : [],
      image_urls: image_urls,
      audio_url: audio_url,
      video_url: video_url,
      design: design
    }
    data[:media_attachments] = media_manifest(capsule) if include_message
    if include_message && !capsule.draft? && unlocked
      data[:message_sections] = capsule.editor_message_sections.includes(:user).order(:id)
        .select { |section| section.body.present? }.map(&:contribution)
    end
    data
  end

  def collaboration_draft?
    @capsule.draft? && @capsule.collaboration_document.present?
  end

  def collaboration_content_submitted?
    submitted = params[:capsule]
    return false unless submitted.respond_to?(:keys)

    (submitted.keys.map(&:to_s) & %w[title message design image_signed_id image_signed_ids audio_signed_id audio_signed_ids video_signed_id video_signed_ids document_signed_ids removed_attachment_ids remote_image_urls images audio video documents]).any?
  end

  def delivery_settings_submitted?
    submitted = params[:capsule]
    submitted.respond_to?(:keys) && (submitted.keys.map(&:to_s) & %w[unlock_at recipient_emails]).any?
  end

  def media_manifest(capsule)
    { "image" => :images, "audio" => :audio, "video" => :video }.flat_map do |kind, name|
      capsule.public_send(name).attachments.includes(:blob).map do |attachment|
        { id: attachment.id, kind: kind, size: attachment.blob.byte_size, url: rails_blob_url(attachment.blob) }
      end
    end.sort_by { |attachment| attachment[:id] }
  end

  def public_design(design)
    {
      "theme" => design.fetch("theme", {}),
      "icon_block" => design.fetch("icon_block", {}),
      "title_block" => design.fetch("title_block", {}),
      "message_block" => design.fetch("message_block", {}),
      "audio_block" => design.fetch("audio_block", nil),
      "video_block" => design.fetch("video_block", nil),
      "hidden_blocks" => design.fetch("hidden_blocks", [])
    }
  end
end
