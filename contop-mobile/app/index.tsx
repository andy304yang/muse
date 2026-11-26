import React from 'react';
import { Redirect } from 'expo-router';

/** Chat is the entry point; the device tab owns pairing and reconnection. */
export default function HomeScreen(): React.JSX.Element {
  return <Redirect href="/(session)" />;
}
