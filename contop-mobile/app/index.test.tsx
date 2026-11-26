import React from 'react';
import { render, screen } from '@testing-library/react-native';
import HomeScreen from '.';
jest.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => {
    const { Text } = require('react-native');
    return <Text testID="initial-route">{href}</Text>;
  },
}));
test('launch enters the chat workspace; pairing belongs to the device tab', () => {
  render(<HomeScreen />);
  expect(screen.getByTestId('initial-route').props.children).toBe('/(session)');
});
