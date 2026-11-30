import { LOCAL_USER_ID, type ICurrentUserProvider } from "@weaveforge/core";

/** Who owns a folder write: the signed-in user, or the local user when signed out (files need no account). */
export function localUserSession(session: ICurrentUserProvider): ICurrentUserProvider {
  const id = async () => (await session.getCurrentUserId()) ?? LOCAL_USER_ID;
  return { getCurrentUserId: id, requireUserId: id };
}
