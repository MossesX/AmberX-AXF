/**
 * Owner login (mock). The one person who signs in is the owner; viewers never see or need this screen, so it is not
 * in the nav and is reached at #/login only.
 *
 * Signed out: the logo, "Owner sign in" and a name and passcode. Nothing is checked: any input (or none) signs in,
 * sets the owner flag (../../owner) and opens the feed as the owner.
 * Signed in: the owner's avatar, with Sign out.
 */
import { useState, type FormEvent } from 'react';
import { Button, Chip, Note, TextField } from '../../axf/react';
import { Avatar } from '../../look/Avatar';
import { Logo } from '../../look/Logo';
import { signInOwner, signOutOwner, useOwner } from '../../owner';
import { me } from '../../sample';
import './login.css';

export const meta = { id: 'login', title: 'Owner login', icon: 'lock', nav: false };

const goFeed = () => { window.location.hash = '#/feed'; };

function SignedIn() {
  return (
    <div className="xg-login__body">
      <Avatar who="brett" size="lg" label={me.name} />
      <div className="xg-login__head">
        <h1 className="xg-login__title">{me.name}</h1>
        <p className="xg-login__sub">Signed in as the owner. You can post, schedule shows and send invites.</p>
      </div>
      <div className="xg-login__actions" role="toolbar" aria-label="Owner session">
        <Button tone="primary" icon="home" onClick={goFeed}>Go to the feed</Button>
        <Button tone="neutral" icon="logout" onClick={signOutOwner}>Sign out</Button>
      </div>
    </div>
  );
}

function SignInForm() {
  const [name, setName] = useState('');
  const [passcode, setPasscode] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    signInOwner();
    goFeed();
  };

  return (
    <form className="xg-login__body" onSubmit={submit} noValidate>
      <div className="xg-login__head">
        <h1 className="xg-login__title">Owner sign in</h1>
        <p className="xg-login__sub">Only {me.name} signs in. Everyone else just watches.</p>
      </div>
      <div className="xg-login__fields">
        <TextField label="Name" name="name" value={name} onChange={setName} placeholder={me.name} autoFocus />
        <TextField label="Passcode" name="passcode" type="password" value={passcode} onChange={setPasscode} placeholder="Any passcode" />
      </div>
      <Note tone="info" icon="info">Mockup: nothing is checked. Any name and passcode sign you in.</Note>
      <div className="xg-login__actions" role="toolbar" aria-label="Sign in">
        <Button type="submit" tone="primary" icon="lock">Sign in</Button>
        <Button tone="ghost" onClick={goFeed}>Back to the feed</Button>
      </div>
    </form>
  );
}

export default function Login(_props: { param?: string }) {
  const owner = useOwner();
  return (
    <div className="xg-login">
      <section className="xg-login__card" aria-label="Owner login">
        <div className="xg-login__brand">
          <Logo variant="full" />
          <Chip>Mockup</Chip>
        </div>
        {owner ? <SignedIn /> : <SignInForm />}
      </section>
    </div>
  );
}
