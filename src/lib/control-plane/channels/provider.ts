import type { MessagingChannel } from "../domain/types";

/**
 * A messaging provider behind a channel webhook (Twilio today): it proves an
 * inbound call came from it, reads the message out of it, and sends Veqi's
 * reply. A webhook only sees this interface, so the provider can be swapped.
 */

/** One message the owner sent, as a provider delivers it. */
export interface InboundChannelMessage {
  channel: MessagingChannel;
  /** The provider's id of the message: a repeated delivery carries the same one. */
  deliveryId: string;
  /** The sender, E.164 (`+33612345678`). */
  from: string;
  /** The text; empty for a message without any (media only). */
  text: string;
  /** The files attached (a voice note, a picture); absent when there are none. */
  media?: InboundMedia[];
}

/** A file attached to an inbound message, fetched with `ChannelProvider.downloadMedia`. */
export interface InboundMedia {
  url: string;
  /** `audio/ogg` for a WhatsApp voice note. */
  contentType: string;
}

export interface ChannelProvider {
  readonly channel: MessagingChannel;
  /** Whether the call was signed by the provider; `body` is the request's raw body. */
  authenticate(request: Request, body: string): boolean;
  /** The message the call carries; undefined when it carries none (a status callback, a malformed call). */
  parse(body: string): InboundChannelMessage | undefined;
  /** Sends text to the address (E.164); throws when the provider refuses it. */
  send(to: string, text: string): Promise<void>;
  /** The attached file's bytes (the provider's media URLs need its credentials); throws when it cannot be fetched. */
  downloadMedia?(media: InboundMedia): Promise<Blob>;
  /** What the webhook answers the provider with once the call is accepted. */
  acknowledgement(): Response;
}
