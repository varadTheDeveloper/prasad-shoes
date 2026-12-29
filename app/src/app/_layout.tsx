import { useEffect, useState } from 'react';
import { loadLang, useLang } from '@/lib/i18n';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/lib/auth';
import { Loading } from '@/components/ui';
import { C } from '@/lib/theme';

function Gate() {
  const { me, ready } = useAuth();
  // A new language redraws every screen once (screens use t() from '@/lib/i18n').
  const { lang } = useLang();
  useEffect(() => {
    loadLang();
  }, []);
  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: C.ground, justifyContent: 'center' }}>
        <Loading />
      </View>
    );
  }
  return (
    <Stack key={lang} screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.ground } }}>
      <Stack.Protected guard={!me}>
        <Stack.Screen name="login" />
        <Stack.Screen name="forgot-password" />
      </Stack.Protected>
      {/* Opened from the owner's reset email – works logged in or out. */}
      <Stack.Screen name="reset-password" />
      <Stack.Protected guard={!!me}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="change-password" />
        <Stack.Screen name="order/[id]" />
        <Stack.Screen name="labels" />
        <Stack.Screen name="post-office" />
        <Stack.Screen name="staff/[id]" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [qc] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: (n, e: any) => n < 2 && !(e?.status >= 400 && e?.status < 500), staleTime: 10_000, refetchOnWindowFocus: true },
        },
      }),
  );
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <StatusBar style="dark" />
          <Gate />
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
