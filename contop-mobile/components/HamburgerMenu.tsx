import React, { useState } from 'react';
import { Dimensions, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Text from './Text';
import useAIStore from '../stores/useAIStore';
import { LAYOUT_OPTIONS } from '../types';
import type { LayoutMode } from '../types';

type HamburgerMenuProps = {
  onNewSession: () => void;
  onHistory: () => void;
  onSettings: () => void;
  onDisconnect?: () => void;
};

export default function HamburgerMenu({
  onNewSession,
  onHistory,
  onSettings,
  onDisconnect,
}: HamburgerMenuProps): React.JSX.Element {
  const { layoutMode, orientation, setLayoutMode } = useAIStore();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);

  const visibleOptions = LAYOUT_OPTIONS.filter((o) => o.orientation === orientation);

  function handleSelect(mode: LayoutMode) {
    setLayoutMode(mode);
    setOpen(false);
  }

  function handleAction(action: () => void) {
    setOpen(false);
    action();
  }

  const dropdownTop = insets.top + 56;
  const screenHeight = Dimensions.get('window').height;
  const maxDropdownHeight = screenHeight - dropdownTop - insets.bottom - 16;

  return (
    <View testID="hamburger-menu-container">
      {/* Trigger button - 36x36 glassmorphic circle */}
      <Pressable
        testID="hamburger-menu-button"
        onPress={() => setOpen(true)}
        style={styles.triggerButton}
        hitSlop={8}
        accessibilityLabel="打开菜单"
        accessibilityRole="button"
      >
        <Ionicons name="menu-outline" size={18} color="#20242C" />
      </Pressable>

      {/* Dropdown modal */}
      <Modal
        testID="hamburger-menu-modal"
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        {/* Backdrop */}
        <Pressable
          testID="hamburger-menu-backdrop"
          style={StyleSheet.absoluteFillObject}
          onPress={() => setOpen(false)}
          accessibilityLabel="关闭菜单"
        />

        {/* Dropdown panel */}
        <View
          style={[styles.dropdown, { top: dropdownTop, maxHeight: maxDropdownHeight }]}
          testID="hamburger-menu-dropdown"
          accessibilityRole="menu"
        >
          <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
            {/* Layout section */}
            <Text style={styles.sectionLabel} accessibilityRole="header">
              {orientation === 'portrait' ? "竖屏布局" : "横屏布局"}
            </Text>
            {visibleOptions.map((opt) => (
              <Pressable
                key={opt.mode}
                testID={`layout-option-${opt.mode}`}
                onPress={() => handleSelect(opt.mode)}
                style={[styles.item, opt.mode === layoutMode && styles.itemActive]}
                accessibilityRole="menuitem"
                accessibilityState={{ selected: opt.mode === layoutMode }}
                accessibilityLabel={opt.label}
              >
                <Ionicons
                  name={opt.icon as keyof typeof Ionicons.glyphMap}
                  size={14}
                  color={opt.mode === layoutMode ? '#095BB9' : '#9CA3AF'}
                />
                <Text style={[styles.itemText, opt.mode === layoutMode && styles.itemTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            ))}

            {/* Session section */}
            <View style={styles.divider} />
            <Text style={styles.sectionLabel} accessibilityRole="header">会话</Text>
            <Pressable
              testID="hamburger-new-session"
              onPress={() => handleAction(onNewSession)}
              style={styles.item}
              accessibilityRole="menuitem"
              accessibilityLabel="新建会话"
            >
              <Ionicons name="add-outline" size={14} color="#69717F" />
              <Text style={styles.itemText}>新建会话</Text>
            </Pressable>
            <Pressable
              testID="hamburger-history"
              onPress={() => handleAction(onHistory)}
              style={styles.item}
              accessibilityRole="menuitem"
              accessibilityLabel="历史记录"
            >
              <Ionicons name="time-outline" size={14} color="#69717F" />
              <Text style={styles.itemText}>历史记录</Text>
            </Pressable>

            {/* Settings + Disconnect */}
            <View style={styles.divider} />
            <Pressable
              testID="hamburger-settings"
              onPress={() => handleAction(onSettings)}
              style={styles.item}
              accessibilityRole="menuitem"
              accessibilityLabel="设置"
            >
              <Ionicons name="settings-outline" size={14} color="#69717F" />
              <Text style={styles.itemText}>设置</Text>
            </Pressable>
            {onDisconnect && (
              <Pressable
                testID="hamburger-disconnect"
                onPress={() => handleAction(onDisconnect)}
                style={styles.item}
                accessibilityRole="menuitem"
                accessibilityLabel="结束会话并停止任务"
                accessibilityHint="结束当前会话并断开连接"
              >
                <Ionicons name="log-out-outline" size={14} color="#EF4444" />
                <Text style={styles.disconnectText}>结束会话并停止任务</Text>
              </Pressable>
            )}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  triggerButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E0E4EA',
  },
  dropdown: {
    position: 'absolute',
    left: 16,
    width: 210,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E0E4EA',
    padding: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.6,
    shadowRadius: 24,
    elevation: 8,
  },
  sectionLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: '#6B7280',
    marginBottom: 4,
    marginLeft: 8,
    marginTop: 4,
    letterSpacing: 1,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 8,
  },
  itemActive: {
    backgroundColor: '#F0F2F5',
  },
  itemText: {
    fontSize: 13,
    color: '#69717F',
  },
  itemTextActive: {
    color: '#095BB9',
  },
  divider: {
    height: 1,
    backgroundColor: '#F0F2F5',
    marginVertical: 6,
  },
  disconnectText: {
    fontSize: 13,
    color: '#EF4444',
  },
});
