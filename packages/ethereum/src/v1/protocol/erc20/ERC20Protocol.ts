import { assertNever, Domain } from '@airgap/coinlib-core'
import BigNumber from '@airgap/coinlib-core/dependencies/src/bignumber.js-9.0.0/bignumber'
// @ts-ignore
import * as ethUtil from '@airgap/coinlib-core/dependencies/src/ethereumjs-util-5.2.0'
import { BalanceError, ConditionViolationError, UnsupportedError } from '@airgap/coinlib-core/errors'
import { isHex } from '@airgap/coinlib-core/utils/hex'
import {
  AirGapTransaction,
  AirGapTransactionsWithCursor,
  Amount,
  Balance,
  ExtendedPublicKey,
  FeeDefaults,
  isAmount,
  newAmount,
  newUnsignedTransaction,
  PublicKey,
  SecretKey,
  TransactionDetails,
  TransactionFullConfiguration
} from '@airgap/module-kit'
import { FeeMarketEIP1559Transaction, TransactionFactory } from '@ethereumjs/tx'

import { EthereumInfoClient, EthereumInfoClientTransactionsResult } from '../../clients/info/EthereumInfoClient'
import { EthereumRPCDataTransfer } from '../../clients/node/HttpEthereumNodeClient'
import { EthereumNodeClient } from '../../clients/node/EthereumNodeClient'
import { ERC20ProtocolOptions, EthereumProtocolNetwork, EthereumUnits } from '../../types/protocol'
import {
  EthereumRawUnsignedTransaction,
  EthereumSignedTransaction,
  EthereumTransactionCursor,
  EthereumUnsignedTransaction
} from '../../types/transaction'
import { EthereumUtils } from '../../utils/EthereumUtils'
import { EthereumBaseProtocol, EthereumBaseProtocolImpl } from '../EthereumBaseProtocol'

const EthereumTransaction = require('@airgap/coinlib-core/dependencies/src/ethereumjs-tx-1.3.7/index')

// Interface

export interface ERC20Protocol<_Units extends string, _ProtocolNetwork extends EthereumProtocolNetwork = EthereumProtocolNetwork>
  extends EthereumBaseProtocol<_Units, _ProtocolNetwork> {
  name(): Promise<string | undefined>
  symbol(): Promise<string | undefined>
  decimals(): Promise<number | undefined>
}

// Implementation

export abstract class ERC20ProtocolImpl<_Units extends string, _ProtocolNetwork extends EthereumProtocolNetwork = EthereumProtocolNetwork>
  extends EthereumBaseProtocolImpl<_Units, _ProtocolNetwork>
  implements ERC20Protocol<_Units, _ProtocolNetwork>
{
  protected readonly contractAddress: string

  public constructor(
    nodeClient: EthereumNodeClient,
    infoClient: EthereumInfoClient,
    options: ERC20ProtocolOptions<_Units, _ProtocolNetwork>
  ) {
    super(nodeClient, infoClient, {
      network: options.network,

      name: options.name,
      identifier: options.identifier,

      units: options.units,
      mainUnit: options.mainUnit
    })
    this.contractAddress = options.contractAddress
  }

  // Common

  public async getDetailsFromTransaction(
    transaction: EthereumSignedTransaction | EthereumUnsignedTransaction,
    publicKey: PublicKey | ExtendedPublicKey
  ): Promise<AirGapTransaction<_Units, EthereumUnits>[]> {
    const ethTransactionDetails: AirGapTransaction<string, EthereumUnits>[] = await super.getDetailsFromTransaction(transaction, publicKey)

    switch (transaction.type) {
      case 'signed':
        return this.getDetailsFromSignedContractTransaction(transaction, ethTransactionDetails)
      case 'unsigned':
        return this.getDetailsFromUnsignedContractTransaction(transaction, ethTransactionDetails)
      default:
        assertNever(transaction)
        throw new UnsupportedError(Domain.ETHEREUM, 'Unsupported transaction type.')
    }
  }

  private async getDetailsFromSignedContractTransaction(
    transaction: EthereumSignedTransaction,
    ethTransactionDetails: AirGapTransaction<string, EthereumUnits>[]
  ): Promise<AirGapTransaction<_Units, EthereumUnits>[]> {
    if (ethTransactionDetails.length !== 1) {
      throw new ConditionViolationError(Domain.ERC20, 'More than one ETH transaction detected.')
    }

    const extractedTx = new EthereumTransaction(transaction.serialized)
    const tokenTransferDetails = new EthereumRPCDataTransfer(`0x${extractedTx.data.toString('hex')}`)
    const calledTo: string | undefined =
      extractedTx.to && extractedTx.to.length > 0 ? extractedTx.to.toString('hex') : undefined
    this.assertErc20Call(calledTo, extractedTx.value)

    return [
      {
        ...ethTransactionDetails[0],
        to: [ethUtil.toChecksumAddress(tokenTransferDetails.recipient)],
        amount: newAmount(tokenTransferDetails.amount, 'blockchain')
      }
    ]
  }

  private async getDetailsFromUnsignedContractTransaction(
    transaction: EthereumUnsignedTransaction,
    ethTransactionDetails: AirGapTransaction<string, EthereumUnits>[]
  ): Promise<AirGapTransaction<_Units, EthereumUnits>[]> {
    if (ethTransactionDetails.length !== 1) {
      throw new ConditionViolationError(Domain.ERC20, 'More than one ETH transaction detected.')
    }

    let data: string
    let calledTo: string | undefined
    let nativeValue: string
    if (transaction.ethereumType === 'raw') {
      data = transaction.data
      calledTo = transaction.to
      nativeValue = transaction.value
    } else {
      const typedTransaction: FeeMarketEIP1559Transaction = TransactionFactory.fromSerializedData(
        Buffer.from(transaction.serialized, 'hex')
      ) as FeeMarketEIP1559Transaction

      data = typedTransaction.data.toString('hex')
      calledTo = typedTransaction.to?.toString()
      nativeValue = typedTransaction.value.toString(10)
    }

    this.assertErc20Call(calledTo, nativeValue)
    const tokenTransferDetails = new EthereumRPCDataTransfer(data)

    return [
      {
        ...ethTransactionDetails[0],
        to: [ethUtil.toChecksumAddress(tokenTransferDetails.recipient)],
        amount: newAmount(tokenTransferDetails.amount, 'blockchain')
      }
    ]
  }

  // Offline

  public async signTransactionWithSecretKey(
    transaction: EthereumUnsignedTransaction,
    secretKey: SecretKey
  ): Promise<EthereumSignedTransaction> {
    if (transaction.ethereumType !== 'raw') {
      // no v0 implementation
      throw new ConditionViolationError(Domain.ERC20, 'Unsupported unsigned transaction type.')
    }

    // Details rewriting is not a security boundary: the signer must refuse the
    // same payload, or a caller that skips getDetailsFromTransaction still signs it.
    this.assertErc20Call(transaction.to, transaction.value)

    const rawTransaction: EthereumRawUnsignedTransaction = {
      ...transaction,
      data:
        !transaction.data || transaction.data === '0x'
          ? new EthereumRPCDataTransfer(transaction.to, transaction.value).abiEncoded()
          : transaction.data
    }

    return super.signTransactionWithSecretKey(rawTransaction, secretKey)
  }

  // Online

  public async getTransactionsForPublicKey(
    publicKey: PublicKey | ExtendedPublicKey,
    limit: number,
    cursor?: EthereumTransactionCursor
  ): Promise<AirGapTransactionsWithCursor<EthereumTransactionCursor, _Units, EthereumUnits>> {
    const address: string = await this.getAddressFromPublicKey(publicKey)

    return this.getTransactionsForAddress(address, limit, cursor)
  }

  public async getTransactionsForAddress(
    address: string,
    limit: number,
    cursor?: EthereumTransactionCursor
  ): Promise<AirGapTransactionsWithCursor<EthereumTransactionCursor, _Units, EthereumUnits>> {
    return this.getTransactionsForAddresses([address], limit, cursor)
  }

  public async getTransactionsForAddresses(
    addresses: string[],
    limit: number,
    cursor?: EthereumTransactionCursor
  ): Promise<AirGapTransactionsWithCursor<EthereumTransactionCursor, _Units, EthereumUnits>> {
    return new Promise((overallResolve, overallReject) => {
      const promises: Promise<EthereumInfoClientTransactionsResult>[] = []
      for (const address of addresses) {
        promises.push(this.infoClient.fetchContractTransactions(this.contractAddress, address, limit, cursor))
      }

      Promise.all(promises)
        .then((values) => {
          const page = Math.max(...values.map((txResult) => txResult.cursor.page))
          const transactions: AirGapTransaction<_Units, EthereumUnits>[] = values.reduce((acc, current) => {
            return acc.concat(
              current.transactions.map((tx) => ({
                ...tx,
                amount: newAmount(tx.amount.value, 'blockchain'),
                fee: newAmount<EthereumUnits>(tx.fee.value, 'blockchain'),
                network: this.options.network
              }))
            )
          }, [] as AirGapTransaction<_Units, EthereumUnits>[])

          const hasNext: boolean = transactions.length >= limit

          overallResolve({
            transactions,
            cursor: {
              hasNext,
              page: hasNext ? page : undefined
            }
          })
        })
        .catch(overallReject)
    })
  }

  public async getBalanceOfPublicKey(publicKey: PublicKey | ExtendedPublicKey): Promise<Balance<_Units>> {
    const address: string = await this.getAddressFromPublicKey(publicKey)

    return this.getBalanceOfAddress(address)
  }

  public async getBalanceOfAddress(address: string): Promise<Balance<_Units>> {
    return this.getBalanceOfAddresses([address])
  }

  public async getBalanceOfAddresses(addresses: string[]): Promise<Balance<_Units>> {
    const balances: BigNumber[] = await Promise.all(
      addresses.map((address: string) => {
        return this.nodeClient.callBalanceOf(this.contractAddress, address)
      })
    )

    const totalBalance: BigNumber = balances.reduce((a: BigNumber, b: BigNumber) => a.plus(b))

    return { total: newAmount(totalBalance, 'blockchain') }
  }

  public async getTransactionMaxAmountWithPublicKey(
    publicKey: PublicKey | ExtendedPublicKey,
    to: string[],
    configuration?: TransactionFullConfiguration<EthereumUnits>
  ): Promise<Amount<_Units>> {
    const balance: Balance<_Units> = await this.getBalanceOfPublicKey(publicKey)

    return balance.transferable ?? balance.total
  }

  public async prepareTransactionWithPublicKey(
    publicKey: PublicKey | ExtendedPublicKey,
    details: TransactionDetails<_Units>[],
    configuration?: TransactionFullConfiguration<EthereumUnits>
  ): Promise<EthereumUnsignedTransaction> {
    if (details.length !== 1) {
      throw new ConditionViolationError(Domain.ETHEREUM, 'you cannot have 0 transaction details')
    }

    let fee: Amount<EthereumUnits>
    if (configuration?.fee !== undefined) {
      fee = configuration.fee
    } else {
      const estimatedFee: FeeDefaults<EthereumUnits> = await this.getTransactionFeeWithPublicKey(publicKey, details)
      fee = estimatedFee.medium
    }

    const wrappedFee: BigNumber = new BigNumber(newAmount(fee).blockchain(this.feeUnits).value)
    const wrappedAmount: BigNumber = new BigNumber(newAmount(details[0].amount).blockchain(this.units).value)

    const balance: Balance = await this.getBalanceOfPublicKey(publicKey)
    const wrappedBalance: BigNumber = new BigNumber(newAmount(balance.transferable ?? balance.total).blockchain(this.units).value)

    if (wrappedBalance.isGreaterThanOrEqualTo(wrappedAmount)) {
      const address: string = await this.getAddressFromPublicKey(publicKey)
      const ethBalance: Balance = await super.getBalanceOfAddresses([address])
      const wrappedEthBalance: BigNumber = new BigNumber(newAmount(ethBalance.total).blockchain(this.units).value)

      const estimatedGas: BigNumber = await this.estimateGas(address, details[0].to, wrappedAmount)

      if (wrappedEthBalance.isGreaterThanOrEqualTo(wrappedFee)) {
        const txCount: number = await this.nodeClient.fetchTransactionCount(address)
        const gasPrice: BigNumber = wrappedFee.isEqualTo(0)
          ? new BigNumber(0)
          : wrappedFee.div(estimatedGas).integerValue(BigNumber.ROUND_CEIL)
        const transaction: EthereumRawUnsignedTransaction = newUnsignedTransaction({
          ethereumType: 'raw',
          nonce: EthereumUtils.toHex(txCount),
          gasLimit: EthereumUtils.toHex(estimatedGas.toFixed()),
          gasPrice: EthereumUtils.toHex(gasPrice.toFixed()),
          to: this.contractAddress,
          value: EthereumUtils.toHex(new BigNumber(0).toFixed()),
          chainId: this.options.network.chainId,
          data: new EthereumRPCDataTransfer(details[0].to, EthereumUtils.toHex(wrappedAmount.toFixed())).abiEncoded()
        })

        return transaction
      } else {
        throw new BalanceError(Domain.ERC20, 'not enough ETH balance')
      }
    } else {
      throw new BalanceError(Domain.ERC20, 'not enough token balance')
    }
  }

  // Custom

  public async name(): Promise<string | undefined> {
    return this.nodeClient.getContractName(this.contractAddress)
  }

  public async symbol(): Promise<string | undefined> {
    return this.nodeClient.getContractSymbol(this.contractAddress)
  }

  public async decimals(): Promise<number | undefined> {
    return this.nodeClient.getContractDecimals(this.contractAddress)
  }

  /**
   * Token details replace `to` and `amount` with the ERC-20 transfer arguments.
   * That is only safe when the signed call really is a 0-value call to this token.
   * Otherwise the confirmation screen shows a token transfer while the signature
   * moves native currency to a different account.
   *
   * Value may be a 0x-hex string (raw requests) or the byte buffer ethereumjs-tx
   * exposes on a signed transaction. BigNumber parses 0x strings; a buffer must
   * be read as hex or Buffer.toString(radix) throws and rejects honest transfers.
   */
  private assertErc20Call(calledTo: string | undefined, value: string | Buffer | { toString(base: number): string }): void {
    const nativeValue: BigNumber = this.nativeValue(value)
    if (!nativeValue.isFinite() || !nativeValue.isZero()) {
      throw new ConditionViolationError(Domain.ERC20, 'ERC-20 transactions must transfer 0 native currency')
    }
    const normalizedTo: string = (calledTo ?? '').toLowerCase().replace(/^0x/, '')
    const normalizedContract: string = this.contractAddress.toLowerCase().replace(/^0x/, '')
    if (normalizedTo === '' || normalizedTo !== normalizedContract) {
      throw new ConditionViolationError(Domain.ERC20, 'ERC-20 transactions must call the token contract')
    }
  }

  private nativeValue(value: string | Buffer | { toString(base: number): string }): BigNumber {
    if (typeof value === 'string') {
      const text: string = value.trim()
      if (/^0x/i.test(text)) {
        const hex: string = text.slice(2)
        return new BigNumber(hex.length > 0 ? hex : '0', 16)
      }
      return new BigNumber(text)
    }
    if (Buffer.isBuffer(value)) {
      const hex: string = value.toString('hex')
      return new BigNumber(hex.length > 0 ? hex : '0', 16)
    }
    return new BigNumber(value.toString(10))
  }

  protected async estimateGas(
    fromAddress: string,
    toAddress: string,
    amount: string | number | BigNumber | Amount,
    _data?: string
  ): Promise<BigNumber> {
    let hexAmount: string
    if (typeof amount === 'string' && isHex(amount)) {
      hexAmount = amount
    } else {
      const blockchainAmount: Amount = isAmount(amount) ? newAmount(amount).blockchain(this.units) : newAmount(amount, 'blockchain')

      hexAmount = EthereumUtils.toHex(blockchainAmount.value)
    }

    return this.nodeClient.estimateTransferGas(this.contractAddress, fromAddress, toAddress, hexAmount)
  }
}
