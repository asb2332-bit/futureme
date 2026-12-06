require "uri"

class Capsule < ApplicationRecord
  MAX_PER_USER = 5
  MAX_MEDIA_SIZE = 2.megabytes

  DOCUMENT_TYPES = %w[application/pdf application/msword application/vnd.openxmlformats-officedocument.wordprocessingml.document].freeze

  has_many_attached :documents
  validate :documents_are_valid

  belongs_to :user, optional: true
  has_many :recipients, -> { where(notification_only: false) }, class_name: "CapsuleRecipient"
  has_many :notification_recipients, class_name: "CapsuleRecipient", dependent: :destroy
  has_many :capsule_invitations, dependent: :destroy
  has_many :capsule_editors, dependent: :destroy
  has_many :capsule_editor_leases, dependent: :delete_all
  has_many :message_sections, class_name: "CapsuleMessage", dependent: :delete_all
  has_one :collaboration_document, class_name: "CapsuleCollaborationDocument", dependent: :destroy
  has_many_attached :images
  has_many_attached :audio
  has_many_attached :video
  validates :title, presence: true, unless: :existing_collaboration_draft?
  validates :unlock_at, presence: true, unless: :draft?
  validate :message_or_text_block_is_present, unless: :draft?
  validate :unlock_at_is_in_the_future, if: -> { !draft? && (new_record? || draft_changed?) }
  validate :images_are_valid
  validate :audio_is_valid
  validate :video_is_valid
  validate :media_total_is_valid
  validate :media_files_are_valid
  validate :remote_image_urls_use_https

  def unlocked?
    unlock_at.present? && unlock_at <= Time.current
  end

  def locked?
    !unlocked?
  end

  def editor_message_sections
    message_sections.where(user_id: user_id).or(message_sections.where(user_id: capsule_editors.select(:user_id)))
  end

  def message_content?
    message.present? || Array(design["sealed_blocks"]).any? { |block| block.is_a?(Hash) && block["text"].present? } ||
      (persisted? && editor_message_sections.pluck(:body).any?(&:present?))
  end

  private

  def existing_collaboration_draft?
    draft? && persisted? && collaboration_document.present?
  end

  def message_or_text_block_is_present
    return if message_content?

    errors.add(:message, "can't be blank")
  end

  def unlock_at_is_in_the_future
    errors.add(:unlock_at, "must be in the future") if unlock_at.present? && unlock_at <= Time.current
  end

  def images_are_valid
    images.each do |image|
      errors.add(:images, "must be an image") unless image.blob.content_type&.start_with?("image/")
    end
  end

  def audio_is_valid
    audio.each do |file|
      errors.add(:audio, "must be audio") unless file.blob.content_type&.start_with?("audio/")
    end
  end

  def video_is_valid
    video.each do |file|
      errors.add(:video, "must be video") unless file.blob.content_type&.start_with?("video/")
    end
  end

  def documents_are_valid
    documents.each do |document|
      errors.add(:documents, "must be PDF or Word files") unless DOCUMENT_TYPES.include?(document.blob.content_type)
    end
  end

  def media_total_is_valid
    total_size = (images.blobs + audio.blobs + video.blobs + documents.blobs).sum(&:byte_size)
    errors.add(:base, "uploaded media must be 2 MB or smaller in total") if total_size > MAX_MEDIA_SIZE
  end

  def media_files_are_valid
    (images.blobs + audio.blobs + video.blobs + documents.blobs).each do |file|
      errors.add(:base, "each uploaded file must be 2 MB or smaller") if file.byte_size > MAX_MEDIA_SIZE
    end
  end

  def remote_image_urls_use_https
    Array(design["remote_image_urls"]).each do |image_url|
      uri = URI.parse(image_url)
      errors.add(:design, "remote image URLs must use HTTPS") unless uri.is_a?(URI::HTTPS) && uri.host.present?
    rescue URI::InvalidURIError, TypeError
      errors.add(:design, "remote image URLs must use HTTPS")
    end
  end
end
