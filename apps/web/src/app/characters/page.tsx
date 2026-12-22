import { MemberView } from "@/components/MemberView";
import { requireMember } from "@/lib/viewer";

export default async function MyCharacters() {
  const viewer = await requireMember();
  return (
    <MemberView
      viewer={viewer}
      id={viewer.discordId}
      title="My characters"
      missing={() => (
        <>
          <h1>My characters</h1>
          <p className="muted">You&apos;re not on the roster yet. The bot adds you once it sees you in the Discord server.</p>
        </>
      )}
    />
  );
}
