import { ConnectExtension } from '@magic-ext/connect'
import { OAuthExtension, OAuthProvider } from '@magic-ext/oauth'
import type {
  InstanceWithExtensions,
  MagicSDKAdditionalConfiguration,
  MagicSDKExtensionsOption,
  SDKBase,
} from '@magic-sdk/provider'
import type { RPCProviderModule } from '@magic-sdk/provider/dist/types/modules/rpc-provider'
import type { EthNetworkConfiguration } from '@magic-sdk/types'
import type { Chain } from '@wagmi/core'
import { Magic } from 'magic-sdk'
import { normalizeChainId } from '../utils'
import { MagicConnector } from './magicConnector'

export interface MagicConnectorOptions {
  apiKey: string
  magicSdkConfiguration?: MagicSDKAdditionalConfiguration
  networks?: EthNetworkConfiguration[]
  // New OAuth options for dedicated wallet connector
  oauthOptions?: {
    providers: OAuthProvider[]
    callbackUrl?: string
  }
}

/**
 * Magic Connect Connector class used to connect to wallet using Magic Connect modal
 * This uses the modal UI from Magic itself and styles for it can be configured using
 * magic dashboard. Now supports OAuth providers for social login.
 *
 * @example
 * ```typescript
 * import { MagicConnectConnector } from '@everipedia/wagmi-magic-connector';
 * const connector = new MagicConnectConnector({
 *  options: {
 *     apiKey: YOUR_MAGIC_LINK_API_KEY, //required
 *     oauthOptions: {
 *       providers: ['google', 'facebook'],
 *       callbackUrl: 'https://your-app.com/callback'
 *     },
 *    //...Other options
 *  },
 * });
 * ```
 * @see https://github.com/EveripediaNetwork/wagmi-magic-connector#-usage
 * @see https://magic.link/docs/connect/overview
 */

export class MagicConnectConnector extends MagicConnector {
  magic: InstanceWithExtensions<
    SDKBase,
    MagicSDKExtensionsOption<string>
  > | null
  
  // OAuth properties
  oauthProviders: OAuthProvider[]
  oauthCallbackUrl?: string
  hasOAuthSupport: boolean

  constructor(config: { chains?: Chain[]; options: MagicConnectorOptions }) {
    super(config)
    this.oauthProviders = config.options.oauthOptions?.providers || []
    this.oauthCallbackUrl = config.options.oauthOptions?.callbackUrl
    this.hasOAuthSupport = this.oauthProviders.length > 0
    this.magic = this.getMagicSDK()
  }

  /**
   * Get the Magic Instance with both Connect and OAuth extensions if OAuth is enabled
   * @throws {Error} if Magic API Key is not provided
   */
  getMagicSDK() {
    const { apiKey, magicSdkConfiguration, networks } = this.options
    if (typeof window === 'undefined') {
      return null
    }
    if (this.magic) return this.magic
    
    // Build extensions array based on configuration
    const extensions = [new ConnectExtension()]
    if (this.hasOAuthSupport) {
      extensions.push(new OAuthExtension())
    }
    
    this.magic = new Magic(apiKey, {
      ...magicSdkConfiguration,
      network: magicSdkConfiguration?.network || networks?.[0],
      extensions,
    })
    return this.magic
  }

  /**
   * Enhanced connect method that supports both wallet connection and OAuth
   */
  async connect() {
    // If OAuth providers are configured, we could potentially show a choice
    // For now, we'll prioritize the wallet connection but this could be enhanced
    
    if (this.hasOAuthSupport) {
      // Check if we're returning from an OAuth redirect
      const isOAuthReturn = await this.handleOAuthRedirectResult()
      if (isOAuthReturn) {
        const provider = await this.getProvider()
        const chainId = await this.getChainId()
        const account = await this.getAccount()
        
        provider && this.registerProviderEventListeners(provider)
        
        return {
          account,
          chain: {
            id: chainId,
            unsupported: false,
          },
          provider,
        }
      }
    }
    
    // Standard wallet connection flow
    await this.magic?.wallet.connectWithUI()
    const provider = await this.getProvider()
    const chainId = await this.getChainId()

    provider && this.registerProviderEventListeners(provider)

    const account = await this.getAccount()

    return {
      account,
      chain: {
        id: chainId,
        unsupported: false,
      },
      provider,
    }
  }

  /**
   * Initiate OAuth login with a specific provider
   * @param provider OAuth provider to use
   */
  async loginWithOAuth(provider: OAuthProvider) {
    if (!this.hasOAuthSupport) {
      throw new Error('OAuth is not configured for this connector')
    }
    
    if (!this.oauthProviders.includes(provider)) {
      throw new Error(`Provider ${provider} is not configured`)
    }
    
    const magic = this.getMagicSDK()
    if (!magic) {
      throw new Error('Magic SDK not initialized')
    }
    
    await (magic as any).oauth.loginWithRedirect({
      provider,
      redirectURI: this.oauthCallbackUrl || window.location.href,
    })
  }

  /**
   * Handle OAuth redirect result
   * @returns boolean indicating if this was an OAuth redirect
   */
  private async handleOAuthRedirectResult(): Promise<boolean> {
    if (!this.hasOAuthSupport) return false
    
    try {
      const magic = this.getMagicSDK()
      if (!magic) return false
      
      const result = await (magic as any).oauth.getRedirectResult()
      return result !== null
    } catch {
      return false
    }
  }

  /**
   * Provider events to run methods on various events
   * on user session
   */
  private registerProviderEventListeners(provider: RPCProviderModule) {
    if (provider.on) {
      provider.on('accountsChanged', this.onAccountsChanged)
      provider.on('chainChanged', this.onChainChanged)
      provider.on('disconnect', this.onDisconnect)
    }
  }

  /**
   * Enhanced authorization check that includes OAuth redirect handling
   */
  async isAuthorized() {
    try {
      // Check standard wallet connection
      const walletInfo = await this.magic?.wallet.getInfo()
      if (walletInfo) return true
      
      // Check OAuth connection if enabled
      if (this.hasOAuthSupport) {
        const magic = this.getMagicSDK()
        if (magic) {
          const result = await (magic as any).oauth.getRedirectResult()
          return result !== null
        }
      }
      
      return false
    } catch {
      return false
    }
  }

  /**
   * method that switches chains given a chainId.
   * This only works when user provides multiple networks in options
   * @param chainId
   * @throws {Error} if chainId is not supported
   */
  async switchChain(chainId: number): Promise<Chain> {
    if (!this.options.networks) {
      throw new Error(
        'switch chain not supported: please provide networks in options',
      )
    }

    const normalizedChainId = normalizeChainId(chainId)
    const chain = this.chains.find((x) => x.id === normalizedChainId)
    if (!chain) throw new Error(`Unsupported chainId: ${chainId}`)

    const network = this.options.networks.find(
      (x: string | { chainId: string }) =>
        typeof x === 'object' && x.chainId
          ? normalizeChainId(x.chainId) === normalizedChainId
          : normalizeChainId(x as string) === normalizedChainId,
    )

    if (!network) throw new Error(`Unsupported chainId: ${chainId}`)

    const account = await this.getAccount()
    const provider = await this.getProvider()

    if (provider?.off) {
      provider.off('accountsChanged', this.onAccountsChanged)
      provider.off('chainChanged', this.onChainChanged)
      provider.off('disconnect', this.onDisconnect)
    }

    // Rebuild extensions array
    const extensions = [new ConnectExtension()]
    if (this.hasOAuthSupport) {
      extensions.push(new OAuthExtension())
    }

    this.magic = new Magic(this.options.apiKey, {
      ...this.options.magicSdkConfiguration,
      network: network,
      extensions,
    })

    this.registerProviderEventListeners(this.magic.rpcProvider)
    this.onChainChanged(chain.id)
    this.onAccountsChanged([account])

    return chain
  }
}
