// A test profile that is not meant to meet the first-run encryption offer (chat/vault/first-run-offer.mjs).
// It writes the record the app itself writes for a profile it did not find new (profile "existing", state "none"), so the app takes it for
// what a suite's browser is: a profile that has been used. Only vault-default-offer.e2e.mjs tests the offer, and it does not use this.
// Pass a Playwright context (or page) opened before the first goto; an existing record is never overwritten.
import {OFFER_KEY} from '../../chat/vault/first-run-offer.mjs';
export const answeredOfferScript=({key,now})=>{try{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({v:1,profile:'existing',firstSeen:now,state:'none',offers:0,lastOffer:0}));}catch{}};
export const declareOfferAnswered=target=>target.addInitScript(answeredOfferScript,{key:OFFER_KEY,now:Date.now()});
