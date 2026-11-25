import type { Me } from '../../types'
import { BlockedUsers } from '../BlockedUsers'
import { ReadReceiptsSetting } from '../ReadReceiptsSetting'
import { DiscoverableSetting } from '../DiscoverableSetting'

export function PrivacySection({ me }: { me: Me }) {
  return (
    <div className="settings-section-body">
      <h3 className="settings-h">Privacy</h3>

      <div className="settings-block">
        <DiscoverableSetting me={me} />
      </div>

      <div className="settings-block">
        <ReadReceiptsSetting me={me} />
      </div>

      <div className="settings-block">
        <BlockedUsers />
      </div>

      <div className="settings-block" data-testid="settings-gif-note">
        <h4 className="settings-h2">GIF search</h4>
        <p className="muted-text">GIF search results load from KLIPY's servers when you open the GIF picker.</p>
      </div>

      <div className="settings-block" data-testid="settings-moderation-note">
        <h4 className="settings-h2">How AI moderation works</h4>
        <p className="muted-text">
          SillyChat uses automated AI moderation to find abusive or unsafe messages.
        </p>
        <ul className="settings-list">
          <li>
            <strong>Your message text is sent to an AI provider.</strong> The text of each message is sent to the
            AI model provider the site operator has configured, so it can be classified. Only the text is sent,
            not attachments or profile details.
          </li>
          <li>
            <strong>Checks run after you send.</strong> Your message appears straight away. A check that is still
            running, or that was skipped because the provider was at its limit, leaves the message visible until it
            can be checked.
          </li>
          <li>
            <strong>Flagged messages can be hidden.</strong> A flagged message may be hidden from the conversation and
            is reviewed by site admins. Admins can read the flagged text.
          </li>
          <li>
            <strong>Reports reach admins too.</strong> If you report a message, the reported text goes to site admins
            for review.
          </li>
        </ul>
      </div>
    </div>
  )
}
