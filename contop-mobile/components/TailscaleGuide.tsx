import React from 'react';
import { Modal, ScrollView, Pressable, View, Linking } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Text from './Text';

type TailscaleGuideProps = {
  visible: boolean;
  onClose: () => void;
};

const STEPS = [
  {
    number: 1,
    icon: 'phone-portrait-outline' as const,
    title: "在手机上安装 Tailscale",
    description: "从 App Store 或 Google Play 下载。",
    links: [
      { label: 'App Store', url: 'https://apps.apple.com/app/tailscale/id1470499037' },
      { label: 'Play Store', url: 'https://play.google.com/store/apps/details?id=com.tailscale.ipn' },
    ],
  },
  {
    number: 2,
    icon: 'desktop-outline' as const,
    title: "在电脑上安装 Tailscale",
    description: "从 Tailscale 官网下载。",
    links: [{ label: 'tailscale.com/download', url: 'https://tailscale.com/download' }],
  },
  {
    number: 3,
    icon: 'person-outline' as const,
    title: "登录同一个账号",
    description: "两台设备使用同一账号或单点登录，加入同一个网络。",
    links: [],
  },
  {
    number: 4,
    icon: 'refresh-outline' as const,
    title: "重启 jerry助手 服务",
    description: "服务会检测 Tailscale 地址。",
    links: [],
  },
  {
    number: 5,
    icon: 'qr-code-outline' as const,
    title: "重新扫描二维码",
    description: "新二维码将包含 Tailscale 地址。",
    links: [],
  },
];

export default function TailscaleGuide({ visible, onClose }: TailscaleGuideProps): React.JSX.Element {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View className="flex-1 bg-black/80 justify-end">
        <View className="bg-white rounded-t-2xl border-t border-slate-200 max-h-[85%]">
          {/* Header */}
          <View className="flex-row items-center justify-between px-5 py-4 border-b border-slate-200">
            <Text className="text-lg font-bold text-slate-800">Tailscale 使用指南</Text>
            <Pressable
              testID="tailscale-guide-close"
              onPress={onClose}
              accessibilityLabel="关闭使用指南"
              accessibilityRole="button"
            >
              <Ionicons name="close" size={22} color="#69717F" />
            </Pressable>
          </View>

          <ScrollView className="px-5 py-4" contentContainerStyle={{ paddingBottom: 32 }}>
            {/* One-time setup messaging */}
            <View className="bg-space-blue/10 rounded-xl p-4 mb-6 border border-space-blue/20">
              <Text testID="one-time-header" className="text-base font-semibold text-white mb-1">
                一次配置
              </Text>
              <Text className="text-sm text-slate-600">
                配置完成后，可通过 Tailscale 远程连接。请保持两端在线；配对过期或配置变更时仍可能需要重新扫码。
              </Text>
            </View>

            {/* Steps */}
            {STEPS.map((step) => (
              <View key={step.number} testID={`tailscale-step-${step.number}`} className="flex-row mb-5">
                <View className="w-8 h-8 rounded-full bg-slate-100 items-center justify-center mr-3 mt-0.5">
                  <Text className="text-sm font-bold text-slate-800">{step.number}</Text>
                </View>
                <View className="flex-1">
                  <Text className="text-base font-medium text-slate-800 mb-1">{step.title}</Text>
                  <Text className="text-sm text-slate-600 mb-2">{step.description}</Text>
                  {step.links.length > 0 && (
                    <View className="flex-row flex-wrap gap-2">
                      {step.links.map((link) => (
                        <Pressable
                          key={link.url}
                          testID={`tailscale-link-${link.label.toLowerCase().replace(/\s/g, '-')}`}
                          onPress={() => void Linking.openURL(link.url)}
                          className="bg-slate-100 rounded-lg px-3 py-1.5"
                        >
                          <Text className="text-xs text-space-blue font-medium">{link.label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  )}
                </View>
              </View>
            ))}

            {/* Footer */}
            <View className="bg-green-500/10 rounded-xl p-4 mt-2 border border-green-500/20">
              <Text testID="setup-complete-footer" className="text-sm text-green-400 font-medium">
                配置完成后，请检查两端联网状态并测试远程连接。
              </Text>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
