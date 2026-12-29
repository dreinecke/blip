# Names, photos and the contact review

Read this before you change how Blip finds a person's name or photo, or the contact review.

- **One person lives in several Contacts sources** (iCloud, Exchange, On My
  Mac) under slightly different spellings. That is NOT ambiguity — names
  (`name_for`) and photos (`cmd_avatar`) treat a collision only WITHIN one
  source as ambiguous. Got this wrong twice (2.0.0 photos, 1.9.4 names →
  "Rob T shows as a number").
  **Phone numbers match the way Contacts matches them.** The last-ten key is
  exact, tried first, and decides whenever it hits. Only when it finds nothing
  does the region-aware rule run (`_same_number`): a card saved without a
  country code gets the Mac's region (`AppleLocale`, via
  `calling_codes.py`), and two numbers are the same when their calling codes
  are equal and one national number ends with the other — libphonenumber's
  SHORT_NSN_MATCH, with a floor of seven digits and one refusal Contacts does
  not make: a North American card shorter than ten digits has no area code and
  matches nothing. "123 45 678" is how numbers are saved outside North
  America; before this, every such person, the owner included, was a bare number.
  **Sources are RANKED, never counted** (`_source_ranks`, read from
  `~/Library/Accounts/Accounts4.sqlite`): `0` the local "On My Mac" store,
  which has no backing account and is what the owner typed; `1` the owner's
  own iCloud (CardDAV owned by Apple ID settings); `2` every other synced
  source. The lowest rank offering a name wins outright, and the most common
  spelling only breaks ties WITHIN a rank. Counting sources equally let a
  synced directory of thousands rename people by sheer volume. An unreadable
  Accounts db ranks everything the same, i.e. the old behaviour.
  `_ab_sources()` returns paths IN RANK ORDER, which is also what makes
  `cmd_avatar` — "first source with a photo wins" — prefer the owner's
  picture over a corporate headshot.
  EXCEPTION on top of that: a Family Sharing child's address book (Screen
  Time ▸ Manage Contacts) is mirrored to the parent's Mac as its OWN CardDAV
  store, flagged `isChildDelegate` in the same Accounts db. Contacts.app hides
  those from All Contacts; `_ab_sources()` drops them entirely, or two sons'
  "Mom" cards outvote your own "Monica Gamble" for the same number.
- **Contact review is read-only and separate from configuration.**
  `ContactReview.qml` opens from a conversation and renders models supplied by
  `contact-review.ts`. Only candidates, audit, fingerprint, exact-card open, and exact-card vCard export
  cross the Mac protocol. Handles and opaque tokens travel on bounded stdin;
  no display-name choices or appearance preferences are saved. A group offers
  its participants, never the last speaker as a stand-in for the group.
  Duplicate scans include named conversations and short codes. The private
  `audit-cache.json` holds contact summaries only and is reused only after
  validating the handle-set and current Mac store fingerprints.
