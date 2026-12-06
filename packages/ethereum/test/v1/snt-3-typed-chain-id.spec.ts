// tslint:disable no-floating-promises
import { PublicKey, SecretKey } from '@airgap/module-kit'
import Common from '@ethereumjs/common'
import { FeeMarketEIP1559Transaction, TransactionFactory } from '@ethereumjs/tx'
import chai = require('chai')
import chaiAsPromised = require('chai-as-promised')
import 'mocha'

import { createEthereumProtocol, EthereumTypedUnsignedTransaction } from '../../src/v1'

chai.use(chaiAsPromised)
const expect = chai.expect

const publicKey: PublicKey = {
  type: 'pub',
  format: 'hex',
  value: '02cb897303c2bcbae35a4ccd7f70f7ed7f1b856a852be945cfd17393681e55333f'
}
const secretKey: SecretKey = {
  type: 'priv',
  format: 'hex',
  value: '439fd4b07a55c50497d3a7cb9de505744476a44d1ab4da98beef3597351d1d7d'
}

const attacker: string = '0x2222222222222222222222222222222222222222'

function typedTransfer(chainId: number): EthereumTypedUnsignedTransaction {
  const common: Common = Common.custom({ chainId }, { hardfork: 'london' })
  const transaction: FeeMarketEIP1559Transaction = FeeMarketEIP1559Transaction.fromTxData(
    {
      nonce: '0x1',
      maxFeePerGas: '0x3b9aca00',
      maxPriorityFeePerGas: '0x3b9aca00',
      gasLimit: '0x5208',
      to: attacker,
      value: '0xde0b6b3a7640000',
      chainId,
      data: '0x'
    },
    { common }
  )

  return {
    type: 'unsigned',
    ethereumType: 'typed',
    serialized: transaction.serialize().toString('hex'),
    derivationPath: "m/44'/60'/0'/0/0",
    masterFingerprint: '00000000'
  }
}

describe('SNT-3 typed requests on a non-mainnet protocol must match that chain', () => {
  for (const chainId of [10, 8453, 56]) {
    it(`refuses a typed chainId 1 transaction on protocol chain ${chainId}`, async () => {
      const protocol = createEthereumProtocol({ network: { chainId } })
      const mainnet = typedTransfer(1)

      await expect(protocol.getDetailsFromTransaction(mainnet, publicKey)).to.be.rejectedWith(
        'Refusing chainId 1; this account signs for chainId ' + chainId
      )
      await expect(protocol.signTransactionWithSecretKey(mainnet, secretKey)).to.be.rejectedWith(
        'Refusing chainId 1; this account signs for chainId ' + chainId
      )
    })
  }

  it('still warns and signs a typed chainId 10 request on the Ethereum protocol', async () => {
    const ethereum = createEthereumProtocol()
    const typed = typedTransfer(10)
    const details = await ethereum.getDetailsFromTransaction(typed, publicKey)

    expect(JSON.stringify(details[0].uiAlerts)).to.match(/Optimism/)

    const signed = await ethereum.signTransactionWithSecretKey(typed, secretKey)
    const parsed = TransactionFactory.fromSerializedData(Buffer.from(signed.serialized, 'hex'))
    expect(parsed.common.chainIdBN().toNumber()).to.equal(10)
  })

  it('still signs a raw request whose chainId matches a non-mainnet protocol', async () => {
    const optimism = createEthereumProtocol({ network: { chainId: 10 } })
    const raw = {
      type: 'unsigned' as const,
      ethereumType: 'raw' as const,
      nonce: '0x1',
      gasPrice: '0x3b9aca00',
      gasLimit: '0x5208',
      to: attacker,
      value: '0xde0b6b3a7640000',
      chainId: 10,
      data: '0x'
    }

    const details = await optimism.getDetailsFromTransaction(raw, publicKey)
    expect(details[0].extra.chainId).to.equal(10)

    const signed = await optimism.signTransactionWithSecretKey(raw, secretKey)
    expect(signed.serialized.length).to.be.greaterThan(10)
  })
})
