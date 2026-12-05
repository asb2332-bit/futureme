class Api::CapsuleMessagesController < ApplicationController
  before_action :require_login

  def show
    with_editable_draft { |capsule, mine| render json: sections(capsule, mine) }
  end

  def update
    with_editable_draft do |capsule, mine|
      submitted = params.require(:message_section).permit(:body, :shared, :lock_version)
      unless submitted[:body].is_a?(String) && [true, false].include?(submitted[:shared]) && submitted.key?(:lock_version)
        return render json: { error: "Invalid message section." }, status: :unprocessable_entity
      end
      unless submitted[:lock_version] == (mine.lock_version if mine.persisted?)
        return render json: { error: "Your message was updated in another window. Copy any unsaved text, then reload." }, status: :conflict
      end

      if mine.update(submitted.except(:lock_version))
        render json: sections(capsule, mine)
      else
        render json: { error: mine.errors.full_messages.to_sentence }, status: :unprocessable_entity
      end
    end
  end

  private

  def with_editable_draft
    response.headers["Cache-Control"] = "no-store"
    capsule = Capsule.find(params[:capsule_id])
    capsule.with_lock do
      raise ActiveRecord::RecordNotFound unless capsule.draft? &&
        (capsule.user_id == current_user.id || capsule.capsule_editors.exists?(user: current_user))

      yield capsule, capsule.message_sections.find_or_initialize_by(user: current_user)
    end
  end

  def sections(capsule, mine)
    shared = capsule.editor_message_sections.where(shared: true).where.not(user_id: current_user.id).includes(:user).order(:id)
    {
      mine: { body: mine.body, shared: mine.shared?, lock_version: (mine.lock_version if mine.persisted?) },
      shared: shared.select { |section| section.body.present? }.map(&:contribution)
    }
  end
end
