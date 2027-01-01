# chat-dob

Durable Object chat bridges for WhatsApp and Telegram. A **Tenant** links one
or more **Linked Accounts** through platform **Drivers**, keeps their
**Chats**, **Messages**, and **Attachments**, and can export a searchable
**Corpus**.

## Language

**Tenant**:
An isolation boundary for one customer's messaging data. A **Tenant** owns its
**Linked Accounts**, **Chats**, **Messages**, **Attachments**, **Corpus**, and
webhook subscriptions.
_Avoid_: Bridge, bridge id, workspace, customer

**Linked Account**:
One authenticated WhatsApp Web or Telegram user account connected to a
**Tenant**. A **Tenant** can have several WhatsApp and several Telegram
**Linked Accounts**.
_Avoid_: Bridge, connection, session, bot

**Driver**:
The platform integration that connects a **Linked Account**: WhatsApp or
Telegram.
_Avoid_: Provider, platform, channel

**Pairing**:
The step that turns a platform account into a **Linked Account**, by scanning
a QR code or completing a phone login.
_Avoid_: Linking, login (for the completed state)

**Chat**:
A conversation on a **Driver**: a direct message, a group, or a Telegram
topic.
_Avoid_: Conversation, room, channel, thread

**Message**:
A single authored entry in a **Chat**, with a sender, timestamp, kind, and
body.
_Avoid_: Post, item

**Attachment**:
A file carried by a **Message**, such as an image, video, audio, document, or
sticker.
_Avoid_: Media, file

**Corpus**:
The Markdown collection exported from a **Tenant**'s **Chats**, **Messages**,
and **Attachments**, grouped by chat and UTC month for retrieval.
_Avoid_: Dataset, knowledge base, export

**Conversion**:
Turning an **Attachment** into Markdown text so it can be searched as part of
the **Corpus**.
_Avoid_: Extraction, parsing (for the general act)

**Corpus Index**:
The search index built from a **Corpus**, scoped by **Tenant**, **Driver**,
and **Chat**.
_Avoid_: RAG, vector store, search engine
