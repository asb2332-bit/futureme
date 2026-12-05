class CapsuleMailer < ApplicationMailer
  def sealed(capsule)
    @capsule = capsule
    @link = owner_capsule_link(capsule)
    mail(to: capsule.user.email_address, subject: "Your FutureMe capsule has been sealed")
  end

  def collaborator_invitation(invitation)
    @owner_email = invitation.capsule.user.email_address
    @link = "#{public_origin}#{Rails.application.routes.url_helpers.collaborator_invitation_path(invitation.signed_id(purpose: :collaborator_invitation))}"
    mail(to: invitation.email, subject: "You are invited to edit a FutureMe capsule")
  end

  def recipient_sealed(recipient)
    @capsule = recipient.capsule
    @link = capsule_link(recipient)
    subject = @link ? "A FutureMe capsule is waiting for you" : "A FutureMe capsule you worked on has been sealed"
    mail(to: recipient.email, subject: subject)
  end

  def recipient_reminder(recipient)
    @capsule = recipient.capsule
    @link = capsule_link(recipient)
    mail(to: recipient.email, subject: "A FutureMe capsule opens soon")
  end

  def recipient_unlocked(recipient)
    @link = capsule_link(recipient)
    subject = @link ? "Your FutureMe capsule is ready to open" : "A FutureMe capsule you worked on is now unlocked"
    mail(to: recipient.email, subject: subject)
  end

  private

  def capsule_link(recipient)
    return owner_capsule_link(recipient.capsule) if recipient.owner?
    return if recipient.notification_only?

    "#{public_origin}#{Rails.application.routes.url_helpers.capsule_invitation_link_path(recipient.signed_id(purpose: :capsule_share))}"
  end

  def owner_capsule_link(capsule)
    "#{public_origin}/capsule.html?id=#{capsule.id}"
  end

  def public_origin
    base = ENV["FUTUREME_PUBLIC_URL"].presence || (Rails.env.production? ? nil : "http://localhost:3000")
    uri = URI.parse(base.to_s)
    raise ArgumentError, "Set FUTUREME_PUBLIC_URL to your app origin" unless uri.host.present? && (uri.scheme == "https" || (!Rails.env.production? && uri.scheme == "http")) && uri.userinfo.nil? && ["", "/"].include?(uri.path) && !uri.query && !uri.fragment
    base.chomp('/')
  end
end
